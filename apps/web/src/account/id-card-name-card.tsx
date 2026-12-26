import { type OwnerIdCardName, updateIdCardNameSchema } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, Notice, TextField } from '../platform/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { useOwnerTask } from './owner-task.tsx';
import { Form, fieldErrors } from './screen.tsx';

/** ชื่อที่ใช้เทียบกับบัตรเมื่อเจ้าของต้องขอร้านคืน */
export function IdCardNameCard({ onEnded }: { onEnded: () => void }) {
  const [saved, setSaved] = useState<OwnerIdCardName | null>(null);
  const [value, setValue] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  const load = () => run(async () => setSaved(await api.idCardName()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const save = () => {
    const result = updateIdCardNameSchema.safeParse({ name: value });
    setErrors(fieldErrors(result));
    const name = result.data?.name;
    if (!name) return;
    run(async () => {
      setSaved(await api.updateIdCardName(name));
      setValue(null);
    });
  };

  if (!saved) {
    return (
      error && (
        <>
          <Notice tone="error">{error}</Notice>
          <Button onClick={load}>ลองใหม่</Button>
        </>
      )
    );
  }
  return (
    <>
      <Card>
        <div className={styles.form}>
          <h2>ชื่อตามบัตรประชาชน</h2>
          {value === null ? (
            <div className={styles.item}>
              <strong>{saved.name ?? 'ยังไม่ได้บันทึก'}</strong>
              <Button
                aria-label={saved.name ? 'แก้ชื่อตามบัตรประชาชน' : 'ใส่ชื่อตามบัตรประชาชน'}
                disabled={busy}
                onClick={() => {
                  setErrors({});
                  setValue('');
                }}
              >
                {saved.name ? 'แก้ชื่อ' : 'ใส่ชื่อ'}
              </Button>
            </div>
          ) : (
            <>
              <Form submit="บันทึกชื่อตามบัตร" busy={busy} error={error} onSubmit={save}>
                <TextField
                  label="ชื่อ-นามสกุลตามบัตรประชาชน"
                  autoComplete="name"
                  value={value}
                  error={errors.name}
                  onChange={(event) => setValue(event.target.value)}
                />
              </Form>
              <Button disabled={busy} onClick={() => setValue(null)}>
                ไม่แก้ชื่อ
              </Button>
              <Notice>ชื่อใหม่ใช้ขอร้านคืนได้หลังบันทึกครบ 30 วัน ระหว่างนั้นใช้ชื่อเดิม</Notice>
            </>
          )}
          <p className={styles.detail}>ใช้ยืนยันว่าเป็นคุณ ถ้าเบอร์หายและต้องขอร้านคืน คนขายไม่เห็นชื่อนี้</p>
        </div>
      </Card>
      {confirm}
    </>
  );
}
