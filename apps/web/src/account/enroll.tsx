import { type ReactNode, useState } from 'react';
import { Button, Notice, TextField } from '../platform/index.ts';
import { isBrowserSafe, syncNow, useSyncStatus } from '../sync/index.ts';
import { ApiError, api } from './api.ts';
import { Form, onlyDigits, Screen, useTask } from './screen.tsx';
import { OUTDATED_BROWSER_TEXT } from './texts.ts';
import { useDeviceDatabase } from './use-device-database.ts';

const grouped = (digits: string) =>
  digits.length > 4 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : digits;

/** งานที่เครื่องนี้ยังไม่ได้ส่ง ไม่แสดงอะไรเมื่อส่งครบแล้ว */
function UnsentNotice({ children }: { children: ReactNode }) {
  const status = useSyncStatus(useDeviceDatabase().database);
  const { busy, error, run } = useTask();
  const send = () =>
    run(async () => {
      if (!(await syncNow())) {
        throw new ApiError('offline', 'ยังส่งไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองใหม่ ถ้ายังไม่ได้ให้ติดต่อผู้ดูแลระบบ');
      }
    });
  if (!status?.pending) return null;
  return (
    <>
      <Notice tone="error" icon="cloud">
        มี {status.pending.toLocaleString('en')} รายการที่ยังไม่ได้ส่ง อยู่ในเครื่องนี้ที่เดียว {children}
      </Notice>
      {error && <Notice tone="error">{error}</Notice>}
      <Button disabled={busy} onClick={send}>
        {busy ? 'กำลังส่ง' : 'ลองส่งอีกครั้ง'}
      </Button>
    </>
  );
}

type PairDeviceProps = {
  /** เคยจับคู่แล้ว แต่ข้อมูลในเครื่องหายไป */
  dataLost: boolean;
  onDone: () => void;
  onOwner: () => void;
};

/** เครื่องที่ยังไม่ได้จับคู่ใส่รหัสจากเจ้าของ */
export function PairDevice({ dataLost, onDone, onOwner }: PairDeviceProps) {
  const [code, setCode] = useState('');
  const { busy, error, run } = useTask();
  const ownerButton = <Button onClick={onOwner}>ฉันเป็นเจ้าของ เข้าด้วยเบอร์โทร</Button>;
  const dataLostNotice = dataLost && (
    <Notice tone="error">
      ข้อมูลร้านในเครื่องนี้หายไป จึงต้องจับคู่ใหม่ ให้เจ้าของถอดเครื่องนี้ที่เมนูเครื่องขายก่อน แล้วสร้างรหัสใหม่
    </Notice>
  );
  if (!isBrowserSafe()) {
    return (
      <Screen title="อัปเดต Chrome ก่อนจับคู่เครื่องนี้">
        <Notice tone="error">{OUTDATED_BROWSER_TEXT}</Notice>
        {dataLostNotice}
        {ownerButton}
      </Screen>
    );
  }
  return (
    <Screen
      title="จับคู่เครื่องนี้กับร้าน"
      lead="เจ้าของเปิดแอปในมือถือ ไปที่เมนูเครื่องขาย แล้วกดสร้างรหัสจับคู่ รหัสใช้ได้ครั้งเดียว"
    >
      <UnsentNotice>
        ถ้าจับคู่ใหม่ตอนนี้ รายการเหล่านี้จะยังอยู่ในเครื่อง แต่แอปส่งให้เองไม่ได้อีก ควรส่งให้ครบก่อน
      </UnsentNotice>
      <Form
        submit="จับคู่เครื่อง"
        busy={busy}
        disabled={code.length < 8}
        error={error}
        onSubmit={() =>
          run(async () => {
            await api.enroll({ code });
            onDone();
          })
        }
      >
        <TextField
          label="รหัสจับคู่ 8 หลัก"
          inputMode="numeric"
          autoComplete="off"
          value={grouped(code)}
          onChange={(event) => setCode(onlyDigits(event.target.value, 8))}
        />
        {dataLostNotice}
        <Notice>
          ถ้าใช้แทนเครื่องเดิม ให้เครื่องเดิมส่งบิลให้ครบก่อน บิลที่ยังไม่ส่งจะไม่ย้ายมา และเลขบิลจะเริ่มชุดใหม่
        </Notice>
      </Form>
      {ownerButton}
    </Screen>
  );
}

type ChooseDeviceProps = { usesFirstPin: boolean; onEnrolled: () => void; onOther: () => void };

/** ขั้นสุดท้ายหลังสร้างร้าน */
export function ChooseDevice({ usesFirstPin, onEnrolled, onOther }: ChooseDeviceProps) {
  const { busy, error, run } = useTask();
  const enrollThis = () =>
    run(async () => {
      const [register] = await api.registers();
      if (register) await api.enroll({ registerId: register.id });
      onEnrolled();
    });
  return (
    <Screen title="ร้านพร้อมแล้ว จะขายด้วยเครื่องไหน" lead="เพิ่มหรือเปลี่ยนเครื่องทีหลังได้">
      {usesFirstPin && (
        <Notice>
          ร้านถูกสร้างไว้แล้วจากการกดครั้งก่อน PIN ที่ใช้ได้อาจเป็นค่าที่กรอกครั้งก่อน ถ้าเข้าไม่ได้ให้กด “ลืม PIN” ที่หน้าใส่
          PIN
        </Notice>
      )}
      {isBrowserSafe() ? (
        <Form submit="ขายด้วยเครื่องนี้" busy={busy} error={error} onSubmit={enrollThis} />
      ) : (
        <Notice tone="error">{OUTDATED_BROWSER_TEXT}</Notice>
      )}
      <Button disabled={busy} onClick={onOther}>
        ขายด้วยเครื่องอื่น
      </Button>
    </Screen>
  );
}

type RevokedDeviceProps = { onPair: () => void };

export function RevokedDevice({ onPair }: RevokedDeviceProps) {
  return (
    <Screen title="เครื่องนี้ถูกถอดออกจากร้านแล้ว" lead="กรุณาติดต่อเจ้าของร้านถ้ายังต้องใช้เครื่องนี้ขาย">
      <UnsentNotice>
        ต่อเน็ตไว้ แอปจะส่งให้เจ้าของตรวจเอง อย่าลบแอปหรือล้างข้อมูลเบราว์เซอร์จนกว่าจะส่งครบ
      </UnsentNotice>
      <Button onClick={onPair}>ใส่รหัสจับคู่ใหม่</Button>
    </Screen>
  );
}
