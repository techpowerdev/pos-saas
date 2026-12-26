import type { Register } from '@pos/core';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Dialog, Notice, Switch, TextField } from '../platform/index.ts';
import { syncNow } from '../sync/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { momentText } from './membership-text.ts';
import { useOwnerTask } from './owner-task.tsx';
import { needsCheck } from './recovery-text.ts';
import { Form } from './screen.tsx';
import { clockText, lastContactText, lastSeenText, pendingText } from './texts.ts';
import { UnsentBeforePairing } from './unsent-notice.tsx';

const LATE_BILLS_TEXT = 'บิลที่ค้างอยู่ในเครื่องยังส่งต่อได้อีก 30 วัน และเจ้าของต้องกดรับที่เมนูบิลที่ต้องตรวจ';

type Open =
  | { type: 'replace' | 'revoke'; register: Register; device: NonNullable<Register['device']> }
  | { type: 'code'; register: Register; code: string; expiresAt: string }
  | { type: 'add' };

type DevicesPageProps = {
  /** null คือเปิดบนเครื่องของเจ้าของที่ยังไม่ได้จับคู่ จึงเลือกขายด้วยเครื่องนี้ได้ */
  currentDeviceId: string | null;
  onEnded: () => void;
  onEnrolled: () => void;
  /** เวลาเปิดคำขอของร้านที่เพิ่งกู้คืน เครื่องที่จับคู่ช่วงนั้นต้องตรวจก่อน */
  recoveredAt?: string | undefined;
};

export function DevicesPage(props: DevicesPageProps) {
  const { currentDeviceId, onEnded, onEnrolled, recoveredAt } = props;
  const [registers, setRegisters] = useState<Register[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [name, setName] = useState('');
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  const [usesTables, setUsesTables] = useState(false);

  const load = useCallback(async () => {
    const [latest, settings] = await Promise.all([api.registers(), api.shopSettings()]);
    setRegisters(latest);
    setUsesTables(settings.usesTables);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    run(load);
  }, []);

  const createCode = (register: Register) =>
    run(async () => {
      setOpen(null);
      const { code, expiresAt } = await api.enrollmentCode(register.id);
      setOpen({ type: 'code', register, code, expiresAt: expiresAt });
    });

  const setOrderOnly = ({ id }: Register, isOrderOnly: boolean) =>
    run(async () => {
      await api.setTakesPayment(id, !isOrderOnly);
      // เครื่องนี้ใช้ค่าใหม่เลย เครื่องอื่นได้ตอนรับข้อมูลร้านรอบถัดไป
      void syncNow();
      await load();
    });
  const paying = registers?.filter(({ takesPayment }) => takesPayment) ?? [];
  // จุดที่ตั้งไว้แล้วต้องเปลี่ยนกลับได้แม้ร้านเลิกใช้โต๊ะ
  const canOrderOnly =
    registers !== null &&
    ((usesTables && registers.length > 1) || paying.length < registers.length);

  const isSuspect = ({ device }: Register) =>
    recoveredAt !== undefined && needsCheck(device, recoveredAt);
  const ordered =
    registers && [...registers].sort((a, b) => Number(isSuspect(b)) - Number(isSuspect(a)));

  return (
    <>
      <h1>เครื่องขาย</h1>
      <p className={styles.lead}>จุดคิดเงินหนึ่งจุดใช้ได้ทีละหนึ่งเครื่อง</p>
      {error && <Notice tone="error">{error}</Notice>}
      {currentDeviceId === null && <UnsentBeforePairing />}
      {recoveredAt && registers && (
        <Notice icon="ok">
          <strong>ได้ร้านคืนแล้ว</strong>{' '}
          {registers.some(isSuspect)
            ? 'ตรวจเครื่องที่ขึ้นว่า “ตรวจเครื่องนี้” ถ้าไม่ใช่ของร้าน ให้ถอดเครื่อง'
            : 'ไม่มีเครื่องที่จับคู่ใหม่ในช่วงที่เบอร์หาย'}
        </Notice>
      )}
      {ordered?.map((register) => {
        const { device } = register;
        return (
          <Card key={register.id}>
            <div className={styles.item}>
              <div>
                <h2>{register.name}</h2>
                {device && isSuspect(register) && (
                  <strong className={styles.check}>
                    ตรวจเครื่องนี้ จับคู่เมื่อ {momentText(device.enrolledAt)}
                  </strong>
                )}
                {device ? (
                  <p className={styles.detail}>
                    {device.label}
                    {device.id === currentDeviceId && ' (เครื่องนี้)'}
                    <br />
                    {lastSeenText(device.lastSeenAt)}
                    <br />
                    {pendingText(device.pendingOps)}
                  </p>
                ) : (
                  <p className={styles.detail}>ยังไม่มีเครื่อง</p>
                )}
                <PreviousDevices devices={register.previousDevices} />
              </div>
              <div className={styles.actions}>
                {device ? (
                  <>
                    <Button
                      disabled={busy}
                      onClick={() => setOpen({ type: 'replace', register, device })}
                    >
                      เปลี่ยนเครื่อง
                    </Button>
                    <Button
                      variant="danger"
                      disabled={busy}
                      onClick={() => setOpen({ type: 'revoke', register, device })}
                    >
                      ถอดเครื่อง
                    </Button>
                  </>
                ) : (
                  <>
                    <Button disabled={busy} onClick={() => createCode(register)}>
                      สร้างรหัสจับคู่
                    </Button>
                    {currentDeviceId === null && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await api.enroll({ registerId: register.id });
                            onEnrolled();
                          })
                        }
                      >
                        ขายด้วยเครื่องนี้
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
            {canOrderOnly && (
              <Switch
                label="รับออเดอร์อย่างเดียว"
                hint={register.takesPayment ? 'รับเงินและมีกะของตัวเอง' : 'ไม่มีลิ้นชัก ไม่ต้องเปิดกะ'}
                checked={!register.takesPayment}
                disabled={busy || (register.takesPayment && paying.length === 1)}
                onChange={(isOrderOnly) => setOrderOnly(register, isOrderOnly)}
              />
            )}
          </Card>
        );
      })}
      {paying.length < (registers?.length ?? 0) && paying.every(({ device }) => !device) && (
        <Notice tone="error">
          จุดที่รับเงินได้ยังไม่มีเครื่อง ร้านจึงคิดเงินไม่ได้ ให้จับคู่เครื่อง หรือปิด “รับออเดอร์อย่างเดียว” ของจุดที่มีเครื่อง
        </Notice>
      )}
      {canOrderOnly && <Notice>ร้านต้องมีจุดที่รับเงินได้อย่างน้อยหนึ่งจุด เครื่องที่เปิดกะอยู่ยังรับเงินได้จนปิดกะ</Notice>}
      {registers && (
        <Button disabled={busy} onClick={() => setOpen({ type: 'add' })}>
          เพิ่มจุดคิดเงิน
        </Button>
      )}

      {open?.type === 'replace' && (
        <Dialog title={`เปลี่ยนเครื่องที่ ${open.register.name}`} onClose={() => setOpen(null)}>
          <p>
            เครื่องเดิม: {lastSeenText(open.device.lastSeenAt)} {pendingText(open.device.pendingOps)}
          </p>
          <Notice>
            ควรให้เครื่องเดิมส่งบิลให้ครบก่อน เพราะบิลที่ยังไม่ส่งจะไม่ย้ายไปเครื่องใหม่
            เครื่องเดิมขายต่อได้จนกว่าเครื่องใหม่จะใส่รหัส หลังจากนั้น{LATE_BILLS_TEXT}
          </Notice>
          <Button variant="next" disabled={busy} onClick={() => createCode(open.register)}>
            สร้างรหัสสำหรับเครื่องใหม่
          </Button>
        </Dialog>
      )}
      {open?.type === 'revoke' && (
        <Dialog title={`ถอดเครื่องออกจาก ${open.register.name}`} onClose={() => setOpen(null)}>
          <p>
            {open.device.label}: {lastSeenText(open.device.lastSeenAt)}{' '}
            {pendingText(open.device.pendingOps)}
          </p>
          <Notice tone="error">เครื่องนี้จะหยุดขาย และต้องจับคู่ใหม่จึงใช้ขายได้ {LATE_BILLS_TEXT}</Notice>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              const { id } = open.device;
              run(async () => {
                setOpen(null);
                await api.revokeDevice(id);
                if (id === currentDeviceId) onEnded();
                else await load();
              });
            }}
          >
            ถอดเครื่อง
          </Button>
        </Dialog>
      )}
      {open?.type === 'code' && (
        <PairingCode
          code={open.code}
          expiresAt={open.expiresAt}
          register={open.register}
          onClose={() => {
            setOpen(null);
            run(load);
          }}
        />
      )}
      {open?.type === 'add' && (
        <Dialog title="เพิ่มจุดคิดเงิน" onClose={() => setOpen(null)}>
          <Form
            submit="เพิ่ม"
            busy={busy}
            disabled={name.trim() === ''}
            error={error}
            onSubmit={() =>
              run(async () => {
                await api.addRegister(name);
                setOpen(null);
                setName('');
                await load();
              })
            }
          >
            <TextField
              label="ชื่อจุดคิดเงิน"
              hint="เช่น เคาน์เตอร์หน้า"
              value={name}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
            />
          </Form>
        </Dialog>
      )}
      {confirm}
    </>
  );
}

/** เครื่องที่ถูกถอดแล้วแต่อาจยังมีบิลค้าง หายไปเองเมื่อส่งครบ */
function PreviousDevices({ devices }: { devices: Register['previousDevices'] }) {
  if (devices.length === 0) return null;
  return (
    <>
      <h3 className={styles.previousTitle}>เครื่องเดิมที่ยังไม่ยืนยันว่าส่งบิลครบ</h3>
      <ul className={styles.previous}>
        {devices.map(({ id, label, lastSeenAt, pendingOps, acceptedUntil }) => (
          <li key={id} className={styles.detail}>
            {label}
            <br />
            {lastContactText(lastSeenAt)} {pendingText(pendingOps)}
            <br />
            เปิดแอปในเครื่องนั้นและต่อเน็ต ส่งได้ถึง {momentText(acceptedUntil)}
          </li>
        ))}
      </ul>
    </>
  );
}

type PairingCodeProps = {
  code: string;
  expiresAt: string;
  register: Register;
  onClose: () => void;
};

/** แสดงรหัส และบอกเมื่อเครื่องใหม่จับคู่แล้ว */
function PairingCode({ code, expiresAt, register, onClose }: PairingCodeProps) {
  const [paired, setPaired] = useState<string | null>(null);
  const previousId = register.device?.id;

  useEffect(() => {
    if (paired) return;
    const timer = setInterval(async () => {
      if (Date.parse(expiresAt) < Date.now()) return clearInterval(timer);
      const registers = await api.registers().catch(() => []);
      const device = registers.find((item) => item.id === register.id)?.device;
      if (device && device.id !== previousId) setPaired(device.label);
    }, 3000);
    return () => clearInterval(timer);
  }, [paired, expiresAt, register.id, previousId]);

  return (
    <Dialog title={`จับคู่เครื่องกับ ${register.name}`} onClose={onClose}>
      <div role="status">{paired && <Notice icon="ok">จับคู่กับ {paired} แล้ว</Notice>}</div>
      {!paired && (
        <>
          <p>เปิดแอปในเครื่องที่จะใช้ขาย เลือก “จับคู่เครื่องนี้กับร้าน” แล้วใส่รหัสนี้</p>
          <p className={styles.code}>
            {code.slice(0, 4)}-{code.slice(4)}
          </p>
          <p>ใช้ได้ครั้งเดียว ถึงเวลา {clockText(expiresAt)} น.</p>
        </>
      )}
    </Dialog>
  );
}
