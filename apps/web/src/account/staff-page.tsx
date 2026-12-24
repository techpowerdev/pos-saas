import {
  DISCOUNT_CAP_CHOICES_BP,
  type ListedStaff,
  type ShopSettings,
  type Staff,
} from '@pos/core';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, ChoiceGroup, Dialog, Notice, TextField } from '../platform/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { AuditPage } from './audit-page.tsx';
import { useNewPin } from './new-pin.tsx';
import { useOwnerTask } from './owner-task.tsx';
import { Form } from './screen.tsx';
import { percentText, ROLE_NAMES } from './texts.ts';

const CAP_OPTIONS = DISCOUNT_CAP_CHOICES_BP.map((bp) => ({
  value: String(bp),
  label: percentText(bp),
}));

type Open = { type: 'add' } | { type: 'pin' | 'archive'; person: Staff };

type StaffPageProps = {
  onEnded: () => void;
  /** ให้เครื่องนี้รับ PIN และเพดานใหม่ทันที */
  onChanged: () => Promise<void>;
};

export function StaffPage({ onEnded, onChanged }: StaffPageProps) {
  const [staff, setStaff] = useState<ListedStaff[] | null>(null);
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [showAudit, setShowAudit] = useState(false);
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  const load = useCallback(async () => {
    const [people, shopSettings] = await Promise.all([api.staff(), api.shopSettings()]);
    setStaff(people);
    setSettings(shopSettings);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    run(load);
  }, []);

  const save = (change: () => Promise<unknown>) =>
    run(async () => {
      await change();
      setOpen(null);
      await load();
      await onChanged();
    });
  const close = () => setOpen(null);
  const changeCap = (value: string) =>
    run(async () => {
      const chosen = DISCOUNT_CAP_CHOICES_BP.find((bp) => String(bp) === value);
      if (chosen === undefined || chosen === settings?.discountCapBp) return;
      setSettings(await api.updateShopSettings({ discountCapBp: chosen }));
      await onChanged();
    });

  if (showAudit) {
    return <AuditPage staff={staff ?? []} onEnded={onEnded} onBack={() => setShowAudit(false)} />;
  }
  return (
    <>
      <h1>พนักงาน</h1>
      {error && !open && <Notice tone="error">{error}</Notice>}
      {staff
        ?.filter((person) => !person.archived)
        .map((person) => (
          <Card key={person.id}>
            <div className={styles.item}>
              <div>
                <h2>{person.name}</h2>
                <p className={styles.detail}>
                  {ROLE_NAMES[person.role]}{' '}
                  {person.role === 'owner' ? 'เห็นทุกอย่าง' : 'ไม่เห็นต้นทุน กำไร และรายงาน'}
                </p>
              </div>
              <div className={styles.actions}>
                <Button disabled={busy} onClick={() => setOpen({ type: 'pin', person })}>
                  เปลี่ยน PIN
                </Button>
                {person.role === 'cashier' && (
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() => setOpen({ type: 'archive', person })}
                  >
                    เลิกใช้
                  </Button>
                )}
              </div>
            </div>
          </Card>
        ))}
      {staff && (
        <Button disabled={busy} onClick={() => setOpen({ type: 'add' })}>
          เพิ่มพนักงาน
        </Button>
      )}
      {settings && (
        <Card>
          <div className={styles.form}>
            <ChoiceGroup
              label="คนขายลดราคาเองได้ไม่เกิน"
              options={CAP_OPTIONS}
              value={String(settings.discountCapBp)}
              onChange={changeCap}
            />
            <p className={styles.detail}>
              ลดเกินนี้ต้องให้เจ้าของใส่ PIN เลือก 0% ถ้าไม่ให้ลดเองเลย เครื่องที่ไม่มีเน็ตจะใช้ค่าเดิมจนกว่าจะต่อเน็ต
            </p>
          </div>
        </Card>
      )}
      <Button onClick={() => setShowAudit(true)}>ดูประวัติการทำงาน</Button>

      {open?.type === 'add' && (
        <Dialog title="เพิ่มพนักงาน" onClose={close}>
          <PinForm
            staffRole="cashier"
            withName
            busy={busy}
            error={error}
            onSubmit={(pin, name) => save(() => api.addStaff({ name, pin }))}
          />
        </Dialog>
      )}
      {open?.type === 'pin' && (
        <Dialog title={`เปลี่ยน PIN ของ ${open.person.name}`} onClose={close}>
          {open.person.role === 'owner' && (
            <Notice>มือถือและเครื่องอื่นที่เจ้าของเข้าใช้อยู่จะต้องยืนยันด้วย SMS ใหม่ ใช้เมื่อมือถือหายได้ด้วย</Notice>
          )}
          <PinForm
            staffRole={open.person.role}
            busy={busy}
            error={error}
            onSubmit={(pin) => save(() => api.updateStaff(open.person.id, { pin }))}
          />
        </Dialog>
      )}
      {open?.type === 'archive' && (
        <Dialog title={`เลิกใช้ ${open.person.name}`} onClose={close}>
          <p>{open.person.name} จะเข้าใช้ไม่ได้ ส่วนบิลและประวัติเดิมยังอยู่ครบ</p>
          <p>เครื่องที่ไม่มีเน็ตจะยังรับ PIN เดิมจนกว่าจะต่อเน็ต</p>
          {error && <Notice tone="error">{error}</Notice>}
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => save(() => api.updateStaff(open.person.id, { archived: true }))}
          >
            เลิกใช้
          </Button>
        </Dialog>
      )}
      {confirm}
    </>
  );
}

type PinFormProps = {
  staffRole: Staff['role'];
  withName?: boolean;
  busy: boolean;
  error: string | null;
  onSubmit: (pin: string, name: string) => void;
};

function PinForm({ staffRole, withName = false, busy, error, onSubmit }: PinFormProps) {
  const [name, setName] = useState('');
  const newPin = useNewPin(staffRole);
  return (
    <Form
      submit="บันทึก"
      busy={busy}
      disabled={withName && name.trim() === ''}
      error={error}
      onSubmit={() => {
        const pin = newPin.check();
        if (pin) onSubmit(pin, name);
      }}
    >
      {withName && (
        <TextField
          label="ชื่อที่ใช้เรียก"
          maxLength={120}
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      )}
      {newPin.fields}
    </Form>
  );
}
