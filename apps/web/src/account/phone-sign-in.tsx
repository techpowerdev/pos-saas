import { otpRequestSchema } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, TextField } from '../platform/index.ts';
import { api } from './api.ts';
import { Form, fieldErrors, onlyDigits, useTask } from './screen.tsx';

const RESEND_SECONDS = 60;

/** ยืนยันเบอร์โทรด้วยรหัส SMS ใช้ทั้งสมัคร เข้าใช้ และลืม PIN */
export function PhoneSignIn({ onDone }: { onDone: () => void }) {
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string>();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(0);
  const { busy, error, run } = useTask();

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

  if (challenge === null) {
    return (
      <Form submit="ส่งรหัสทาง SMS" busy={busy} error={error} onSubmit={sendCode}>
        <TextField
          label="เบอร์โทร"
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
            await api.verifyOtp(challenge, code);
            onDone();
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
