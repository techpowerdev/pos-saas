import { otpRequestSchema } from '@pos/core';
import { useEffect, useRef, useState } from 'react';
import { Button, TextField } from '../platform/index.ts';
import { api } from './api.ts';
import { type PhoneChanged, PhoneRestore, PinAfterRestore } from './phone-restore.tsx';
import { Form, fieldErrors, onlyDigits, useTask } from './screen.tsx';

const RESEND_SECONDS = 60;

type PhoneSignInProps = {
  /** `restored` คือเพิ่งเอาเบอร์กลับจากคนที่เปลี่ยนไป */
  onDone: (restored: boolean) => void;
  /** เข้าหรือออกจากขั้นเอาเบอร์กลับ หน้าที่ครอบอยู่จึงเปลี่ยนหัวข้อได้ */
  onRestoring?: (active: boolean) => void;
  /** หน้าถัดไปให้ตั้ง PIN ใหม่อยู่แล้ว */
  setsPinNext?: boolean;
  label?: string;
  /** หน้าล็อก: ปิดไประหว่างรอผลตรวจรหัส สิทธิ์ที่ได้มาทีหลังต้องจบทันที */
  endsIfClosed?: boolean;
};

/** ยืนยันเบอร์โทรด้วยรหัส SMS ใช้ทั้งสมัคร เข้าใช้ และลืม PIN */
export function PhoneSignIn(props: PhoneSignInProps) {
  const {
    onDone,
    onRestoring,
    setsPinNext = false,
    label = 'เบอร์โทร',
    endsIfClosed = false,
  } = props;
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string>();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [changed, setChanged] = useState<PhoneChanged | null>(null);
  const [isRestored, setIsRestored] = useState(false);
  const [wait, setWait] = useState(0);
  const { busy, error, run } = useTask();

  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  /** คืน true เมื่อหน้านี้ถูกปิดไปแล้ว ผลที่มาช้าจึงใช้ต่อไม่ได้ */
  const endIfClosed = () => {
    if (isOpen.current || !endsIfClosed) return false;
    api.endOwner();
    return true;
  };

  useEffect(() => {
    if (wait === 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const sendCode = () => {
    const invalid = fieldErrors(otpRequestSchema.safeParse({ phone })).phone;
    setPhoneError(invalid);
    if (invalid) return;
    run(async () => {
      const { challengeId } = await api.requestOtp(phone);
      setChallenge(challengeId);
      setCode('');
      setWait(RESEND_SECONDS);
    });
  };

  if (isRestored) return <PinAfterRestore onDone={() => onDone(true)} />;
  if (changed && challenge) {
    return (
      <PhoneRestore
        change={changed}
        challengeId={challenge}
        code={code}
        onRestored={() => {
          if (endIfClosed()) return;
          if (setsPinNext) onDone(true);
          else setIsRestored(true);
        }}
        onCancel={() => {
          setChanged(null);
          onRestoring?.(false);
          setChallenge(null);
          setPhone('');
        }}
      />
    );
  }
  if (challenge === null) {
    return (
      <Form submit="ส่งรหัสทาง SMS" busy={busy} error={error} onSubmit={sendCode}>
        <TextField
          label={label}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          error={phoneError}
        />
      </Form>
    );
  }
  return (
    <>
      <Form
        submit="ไปต่อ"
        busy={busy}
        disabled={code.length < 6}
        error={error}
        onSubmit={() =>
          run(async () => {
            let isClosed = false;
            // คำตอบที่หายอาจสร้างสิทธิ์ไปแล้ว จึงตรวจแม้ตอบผิดพลาด
            const result = await api.verifyOtp(challenge, code).finally(() => {
              isClosed = endIfClosed();
            });
            if (isClosed) return;
            if (result.status === 'phone_changed') {
              setChanged(result);
              onRestoring?.(true);
            } else onDone(false);
          })
        }
      >
        <TextField
          label="รหัสจาก SMS"
          hint={`ส่งไปที่ ${phone} แล้ว รหัสใช้ได้ 5 นาที`}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          value={code}
          onChange={(event) => setCode(onlyDigits(event.target.value, 6))}
        />
      </Form>
      <Button disabled={busy || wait > 0} onClick={sendCode}>
        {wait > 0 ? `ส่งรหัสใหม่ได้ใน ${wait} วินาที` : 'ส่งรหัสใหม่'}
      </Button>
      <Button variant="plain" onClick={() => setChallenge(null)}>
        เปลี่ยนเบอร์
      </Button>
    </>
  );
}
