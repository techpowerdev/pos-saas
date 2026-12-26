import type { SignInResult } from '@pos/core';
import { Button, Notice } from '../platform/index.ts';
import { api } from './api.ts';
import { momentText } from './membership-text.ts';
import { useNewPin } from './new-pin.tsx';
import { Form, useTask } from './screen.tsx';

export type PhoneChanged = Extract<SignInResult, { status: 'phone_changed' }>;

type PhoneRestoreProps = {
  change: PhoneChanged;
  challengeId: string;
  code: string;
  onRestored: () => void;
  onCancel: () => void;
};

/** เข้าใช้ด้วยเบอร์ที่เพิ่งถูกเปลี่ยนออกจากร้าน (spec A6) */
export function PhoneRestore({
  change,
  challengeId,
  code,
  onRestored,
  onCancel,
}: PhoneRestoreProps) {
  const { busy, error, run } = useTask();
  return (
    <>
      <Form
        submit="เอาเบอร์นี้กลับมา"
        busy={busy}
        error={error}
        onSubmit={() =>
          run(async () => {
            await api.restorePhone(challengeId, code);
            onRestored();
          })
        }
      >
        <h2>เบอร์นี้ถูกเปลี่ยนแล้ว</h2>
        <p>
          เปลี่ยนเมื่อ {momentText(change.changedAt)} ร้านใช้เบอร์ใหม่ที่ลงท้าย {change.newPhoneEnd}
        </p>
        <Notice>
          <strong>ถ้าคุณไม่ได้เปลี่ยนเอง เอากลับได้ถึง {momentText(change.restorableUntil)}</strong>{' '}
          คนที่ใช้เบอร์ใหม่จะถูกออกจากร้านทันที
        </Notice>
      </Form>
      <Button disabled={busy} onClick={onCancel}>
        เข้าใช้ด้วยเบอร์อื่น
      </Button>
    </>
  );
}

/** คนที่เปลี่ยนเบอร์ไปอาจรู้หรือตั้ง PIN ไว้ จึงชวนเปลี่ยนก่อนทำอย่างอื่น */
export function PinAfterRestore({ onDone }: { onDone: () => void }) {
  const newPin = useNewPin('owner');
  const { busy, error, run } = useTask();
  return (
    <>
      <Form
        submit="ตั้ง PIN ใหม่"
        busy={busy}
        error={error}
        onSubmit={() => {
          const pin = newPin.check();
          if (!pin) return;
          run(async () => {
            const owner = (await api.staff()).find(({ role }) => role === 'owner');
            if (owner) await api.updateStaff(owner.id, { pin });
            onDone();
          });
        }}
      >
        <Notice icon="ok">ได้เบอร์กลับมาแล้ว</Notice>
        <p>ตั้ง PIN เจ้าของใหม่ เผื่อมีคนอื่นรู้ PIN เดิม แล้วตรวจที่เมนูเครื่องขายว่ามีเครื่องที่ไม่รู้จักหรือไม่</p>
        {newPin.fields}
      </Form>
      <Button disabled={busy} onClick={onDone}>
        ใช้ PIN เดิม
      </Button>
    </>
  );
}
