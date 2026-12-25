import { BUSINESS_TYPES, type ShopSettings, type UpdateShopSettings, usesQueue } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, Card, Notice, Switch } from '../platform/index.ts';
import { syncNow } from '../sync/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { Choice } from './choice.tsx';
import { useOwnerTask } from './owner-task.tsx';
import { BUSINESS_TYPE_TEXTS } from './texts.ts';

type ShopTypeCardProps = { onEnded: () => void; onChanged: () => Promise<void> };

/** ประเภทร้านและเลขคิว แตะแล้วบันทึกเลย */
export function ShopTypeCard({ onEnded, onChanged }: ShopTypeCardProps) {
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  const load = () => run(async () => setSettings(await api.shopSettings()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const change = (values: UpdateShopSettings) =>
    run(async () => {
      setSettings(await api.updateShopSettings(values));
      // เครื่องนี้ใช้ค่าใหม่เลย เครื่องอื่นได้ตอนรับข้อมูลร้านรอบถัดไป
      void syncNow();
      await onChanged();
    });

  return (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      {!settings && !error && <p role="status">กำลังเปิดค่าของร้าน</p>}
      {!settings && error && <Button onClick={load}>ลองใหม่</Button>}
      {settings && (
        <>
          <Card>
            <fieldset className={styles.choices}>
              <legend>ประเภทร้าน</legend>
              {BUSINESS_TYPES.map((type) => (
                <Choice
                  key={type}
                  title={BUSINESS_TYPE_TEXTS[type].name}
                  detail={BUSINESS_TYPE_TEXTS[type].detail}
                  selected={settings.businessType === type}
                  disabled={busy}
                  onClick={() => {
                    if (settings.businessType !== type) change({ businessType: type });
                  }}
                />
              ))}
            </fieldset>
          </Card>
          <Card>
            <Switch
              label="ใช้เลขคิว"
              hint="ออกเลขคิว และเลือกกลับบ้านหรือกินที่ร้าน"
              checked={usesQueue({
                businessType: settings.businessType,
                modules: { queue: settings.usesQueue },
              })}
              disabled={busy}
              onChange={(checked) => change({ usesQueue: checked })}
            />
          </Card>
          <p className={styles.detail}>บิลที่ปิดแล้วไม่เปลี่ยน เครื่องที่ไม่มีเน็ตจะใช้ค่าเดิมจนกว่าจะต่อเน็ต</p>
        </>
      )}
      {confirm}
    </>
  );
}
