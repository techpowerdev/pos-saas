import { type ShopTaxProfile, updateTaxProfileSchema } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, Dialog, ignoreRepeatTap, Notice } from '../platform/index.ts';
import { syncNow } from '../sync/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { useOwnerTask } from './owner-task.tsx';
import { Form, fieldErrors } from './screen.tsx';
import { TaxIdField, TaxIdNotice } from './tax-id-field.tsx';
import { VatStatusCard } from './vat-status-card.tsx';

/** เลขผู้เสียภาษีบนใบเสร็จ ร้านที่จด VAT ดูได้อย่างเดียว และสถานะ VAT */
export function TaxProfileCard({ onEnded }: { onEnded: () => void }) {
  const [profile, setProfile] = useState<ShopTaxProfile | null>(null);
  const [open, setOpen] = useState<'edit' | 'remove' | null>(null);
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  const load = () => run(async () => setProfile(await api.taxProfile()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const save = (taxId: string | null) =>
    run(async () => {
      setProfile(await api.updateTaxId(taxId));
      setOpen(null);
      // เครื่องนี้ใช้เลขใหม่ทันที เครื่องอื่นได้ตอนรับข้อมูลร้านรอบถัดไป
      void syncNow();
    });
  /** เซิร์ฟเวอร์อาจบันทึกแล้วแต่คำตอบหาย จึงโหลดใหม่แทนการแสดงค่าที่จำไว้ */
  const cancel = () => {
    setOpen(null);
    // คำขอที่ส่งไปแล้วยังไม่จบ ผลหรือข้อผิดพลาดของมันจะขึ้นบนการ์ดเอง
    if (busy) return;
    setProfile(null);
    load();
  };

  if (!profile) {
    return (
      error && (
        <>
          <Notice tone="error">{error}</Notice>
          <Button onClick={load}>ลองใหม่</Button>
        </>
      )
    );
  }
  const { taxId, vatRegistered } = profile;
  const isEditing = !vatRegistered && (!taxId || open === 'edit');
  return (
    <>
      {!taxId && (
        <Notice>
          <strong>ใบเสร็จยังไม่มีเลขผู้เสียภาษี</strong> กฎหมายกำหนดให้ใบเสร็จมีเลขของร้าน
        </Notice>
      )}
      <Card>
        <div className={styles.form}>
          <h2>ข้อมูลผู้เสียภาษี</h2>
          {taxId && !isEditing && (
            <div className={styles.item}>
              <div>
                <p className={styles.detail}>เลขที่แสดงบนใบเสร็จ</p>
                <strong>{taxId}</strong>
              </div>
              {!vatRegistered && (
                <div className={styles.actions}>
                  <Button disabled={busy} onClick={() => setOpen('edit')}>
                    เปลี่ยน
                  </Button>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={({ nativeEvent }) => {
                      // ปุ่มยืนยันในหน้าต่างอาจขึ้นมาทับปุ่มนี้พอดี
                      ignoreRepeatTap(nativeEvent);
                      setOpen('remove');
                    }}
                  >
                    เอาเลขออก
                  </Button>
                </div>
              )}
            </div>
          )}
          {error && !open && !isEditing && (
            <>
              <Notice tone="error">{error}</Notice>
              <Button onClick={load}>ลองใหม่</Button>
            </>
          )}
          {isEditing && <TaxIdForm busy={busy} error={error} onSubmit={save} />}
          {open === 'edit' && (
            <Button disabled={busy} onClick={cancel}>
              ไม่เปลี่ยน
            </Button>
          )}
          {!vatRegistered && (
            <p className={styles.detail}>
              ใบเสร็จของบิลที่ปิดไปแล้วไม่เปลี่ยน เครื่องที่ไม่มีเน็ตจะใช้ข้อมูลเดิมจนกว่าจะต่อเน็ต
            </p>
          )}
        </div>
      </Card>
      <VatStatusCard
        profile={profile}
        onEnded={onEnded}
        onProfile={(next) => {
          setProfile(next);
          void syncNow();
        }}
      />
      {open === 'remove' && (
        <Dialog title="เอาเลขผู้เสียภาษีออก" onClose={cancel}>
          <p>ใบเสร็จของบิลใหม่จะไม่มีเลข ส่วนใบเสร็จของบิลเดิมยังมีเลขอยู่</p>
          {error && <Notice tone="error">{error}</Notice>}
          <Button variant="danger" disabled={busy} onClick={() => save(null)}>
            เอาเลขออก
          </Button>
        </Dialog>
      )}
      {confirm}
    </>
  );
}

type TaxIdFormProps = {
  busy: boolean;
  error: string | null;
  onSubmit: (taxId: string) => void;
};

function TaxIdForm({ busy, error, onSubmit }: TaxIdFormProps) {
  const [value, setValue] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <Form
      submit="บันทึก"
      busy={busy}
      error={error}
      onSubmit={() => {
        const result = updateTaxProfileSchema.safeParse({ taxId: value });
        setErrors(fieldErrors(result));
        if (result.data?.taxId) onSubmit(result.data.taxId);
      }}
    >
      <TaxIdField
        value={value}
        error={errors.taxId}
        onChange={(event) => setValue(event.target.value)}
      />
      <TaxIdNotice />
    </Form>
  );
}
