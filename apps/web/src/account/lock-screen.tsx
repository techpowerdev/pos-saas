import type { DeviceProfile } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, ChoiceButton, Dialog, Notice } from '../platform/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { deviceStore } from './device-store.ts';
import { useNewPin } from './new-pin.tsx';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { NO_ATTEMPTS } from './pin-attempts.ts';
import { PinEntry, usePinEntry } from './pin-entry.tsx';
import { RecoveryNotices, useRecoveryStatus } from './recovery-notices.tsx';
import { Form, useTask } from './screen.tsx';
import { ROLE_NAMES, WRONG_PIN_TEXT } from './texts.ts';
import { unlock } from './unlock.ts';

type StaffWithPin = DeviceProfile['staff'][number];
export type Seller = { id: string; name: string; role: 'owner' | 'cashier'; online: boolean };

type LockScreenProps = {
  profile: DeviceProfile;
  onOpen: (seller: Seller) => void;
  onRevoked: () => void;
  onProfileChange: () => void;
  onRecover: () => void;
};

/** ใครกำลังขาย และใส่ PIN ใช้ได้ตอนไม่มีเน็ต */
export function LockScreen(props: LockScreenProps) {
  const { profile, onOpen, onRevoked, onProfileChange, onRecover } = props;
  const { status: recovery, setStatus: setRecovery } = useRecoveryStatus();
  const [isObjecting, setIsObjecting] = useState(false);
  const { staff, shop, register } = profile;
  const [selectedId, setSelectedId] = useState(staff[0]?.id);
  const [forgot, setForgot] = useState(false);
  const person = staff.find((item) => item.id === selectedId) ?? staff[0];

  // ใครล็อกหน้าจอก็ตาม สิทธิ์เจ้าของบนเซิร์ฟเวอร์ต้องไม่ค้างให้คนถัดไป
  useEffect(() => {
    api.endOwner();
  }, []);

  const check = async (who: StaffWithPin, pin: string): Promise<string | null> => {
    const result = await unlock(who, pin);
    switch (result.status) {
      case 'open':
        onOpen({ id: who.id, name: who.name, role: who.role, online: result.ownerOnline });
        return null;
      case 'refused':
        if (result.code === 'device_revoked' || result.code === 'device_required') onRevoked();
        return result.message;
      case 'wrong':
        return WRONG_PIN_TEXT;
      case 'paused':
        return null;
    }
  };
  const entry = usePinEntry({
    person,
    keyboard: !forgot && !isObjecting,
    onPin: async (pin) => (person ? check(person, pin) : null),
  });

  if (!person) return null;
  return (
    <main className={styles.lock}>
      <header className={styles.lockShop}>
        <h1>{shop.name}</h1>
        <p>{register.name}</p>
      </header>
      <section className={styles.lockPad}>
        {recovery && (
          <RecoveryNotices
            notices={recovery.notices}
            onChange={setRecovery}
            onOpenChange={(isOpen) => {
              setIsObjecting(isOpen);
              // สิทธิ์ที่เพิ่งยืนยันเพื่อคัดค้านต้องไม่ค้างให้คนถัดไป
              if (!isOpen) api.endOwner();
            }}
          />
        )}
        {recovery?.mine && recovery.mine.status !== 'rejected' && (
          <Button onClick={onRecover}>ดูคำขอกู้ร้านของเครื่องนี้</Button>
        )}
        <h2>ใครกำลังขาย</h2>
        <div className={styles.people}>
          {staff.map((item) => (
            <ChoiceButton
              key={item.id}
              selected={item.id === person.id}
              onClick={() => {
                if (entry.checking) return;
                setSelectedId(item.id);
                entry.clear();
              }}
            >
              <span className={styles.person}>
                <span>{item.name}</span>
                <span>{ROLE_NAMES[item.role]}</span>
              </span>
            </ChoiceButton>
          ))}
        </div>
        <PinEntry {...entry.view} />
        <Button variant="plain" onClick={() => setForgot(true)}>
          ลืม PIN
        </Button>
      </section>
      {forgot && (
        <ForgotPin
          person={person}
          onRecover={onRecover}
          onClose={() => {
            setForgot(false);
            api.endOwner();
          }}
          onChanged={() => {
            deviceStore.changeAttempts(person.id, () => NO_ATTEMPTS).then(entry.refreshPause);
            entry.clear();
            onProfileChange();
          }}
        />
      )}
    </main>
  );
}

type ForgotPinProps = {
  person: StaffWithPin;
  onClose: () => void;
  onChanged: () => void;
  onRecover: () => void;
};

function ForgotPin({ person, onClose, onChanged, onRecover }: ForgotPinProps) {
  const [step, setStep] = useState<'phone' | 'pin' | 'done'>('phone');
  const newPin = useNewPin('owner');
  const { busy, error, run } = useTask();

  if (person.role === 'cashier') {
    return (
      <Dialog title="ลืม PIN" onClose={onClose}>
        <p>ให้เจ้าของเข้าใช้ แล้วตั้ง PIN ใหม่ให้ {person.name} ที่เมนูพนักงาน</p>
      </Dialog>
    );
  }
  return (
    <Dialog title="ตั้ง PIN เจ้าของใหม่" onClose={onClose}>
      {step === 'phone' && (
        <>
          <p>ยืนยันด้วยเบอร์โทรที่ใช้สมัครร้าน</p>
          <PhoneSignIn setsPinNext onDone={() => setStep('pin')} />
          <Button variant="plain" onClick={onRecover}>
            เบอร์เจ้าของใช้ไม่ได้แล้ว
          </Button>
        </>
      )}
      {step === 'pin' && (
        <Form
          submit="ตั้ง PIN ใหม่"
          busy={busy}
          error={error}
          onSubmit={() => {
            const pin = newPin.check();
            if (!pin) return;
            run(async () => {
              await api.updateStaff(person.id, { pin });
              onChanged();
              setStep('done');
            });
          }}
        >
          {newPin.fields}
        </Form>
      )}
      {step === 'done' && (
        <>
          <Notice icon="ok">ตั้ง PIN ใหม่แล้ว ใช้ PIN ใหม่เข้าใช้ได้เลย</Notice>
          <Button variant="next" onClick={onClose}>
            กลับไปใส่ PIN
          </Button>
        </>
      )}
    </Dialog>
  );
}
