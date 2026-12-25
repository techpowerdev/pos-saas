import { type ShopName, updateShopNameSchema } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, Notice, TextField } from '../platform/index.ts';
import { syncNow } from '../sync/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { useOwnerTask } from './owner-task.tsx';
import { Form, fieldErrors } from './screen.tsx';

type ShopNameCardProps = {
  onEnded: () => void;
  /** ให้หัวแอปและหน้าใส่ PIN ใช้ชื่อใหม่ */
  onRenamed: (name: string) => Promise<void>;
};

/** ชื่อร้านบนเอกสารที่ออกหลังจากนี้ */
export function ShopNameCard({ onEnded, onRenamed }: ShopNameCardProps) {
  const [shop, setShop] = useState<ShopName | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  /** ใช้หลังชื่ออาจเปลี่ยน เครื่องนี้ได้ชื่อใหม่ทันที เครื่องอื่นได้ตอนรับข้อมูลร้านรอบถัดไป */
  const show = async (next: ShopName) => {
    setShop(next);
    void syncNow();
    await onRenamed(next.name);
  };
  /** การบันทึกที่คำตอบหายอาจสำเร็จแล้ว จึงให้ทั้งแอปใช้ชื่อที่โหลดได้ */
  const reload = () => run(async () => show(await api.shopName()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    run(async () => setShop(await api.shopName()));
  }, []);

  const save = (name: string) =>
    run(async () => {
      const saved = await api.updateShopName(name);
      setIsEditing(false);
      await show(saved);
    });
  const cancel = () => {
    setIsEditing(false);
    setShop(null);
    reload();
  };

  if (!shop) {
    return (
      error && (
        <>
          <Notice tone="error">{error}</Notice>
          <Button onClick={reload}>ลองใหม่</Button>
        </>
      )
    );
  }
  return (
    <>
      <Card>
        <div className={styles.form}>
          <h2>ชื่อร้าน</h2>
          {isEditing ? (
            <>
              <ShopNameForm name={shop.name} busy={busy} error={error} onSubmit={save} />
              <Button disabled={busy} onClick={cancel}>
                ไม่เปลี่ยนชื่อ
              </Button>
              {shop.vatRegistered && (
                <Notice>ร้านที่จด VAT ต้องแจ้งเปลี่ยนชื่อสถานประกอบการกับสรรพากรภายใน 15 วันหลังเปลี่ยน</Notice>
              )}
            </>
          ) : (
            <div className={styles.item}>
              <strong>{shop.name}</strong>
              <Button disabled={busy} onClick={() => setIsEditing(true)}>
                เปลี่ยนชื่อ
              </Button>
            </div>
          )}
          <p className={styles.detail}>
            ชื่อนี้อยู่บนใบเสร็จ ใบที่ออกไปแล้วไม่เปลี่ยน เครื่องที่ไม่มีเน็ตจะใช้ชื่อเดิมจนกว่าจะต่อเน็ต
          </p>
        </div>
      </Card>
      {confirm}
    </>
  );
}

type ShopNameFormProps = {
  name: string;
  busy: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
};

function ShopNameForm({ name, busy, error, onSubmit }: ShopNameFormProps) {
  const [value, setValue] = useState(name);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <Form
      submit="บันทึกชื่อ"
      busy={busy}
      error={error}
      onSubmit={() => {
        const result = updateShopNameSchema.safeParse({ name: value });
        setErrors(fieldErrors(result));
        if (result.data) onSubmit(result.data.name);
      }}
    >
      <TextField
        label="ชื่อร้าน"
        autoComplete="organization"
        value={value}
        error={errors.name}
        onChange={(event) => setValue(event.target.value)}
      />
    </Form>
  );
}
