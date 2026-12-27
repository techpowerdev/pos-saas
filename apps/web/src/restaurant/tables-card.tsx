import { type ShopSettings, serviceChargeLabel, serviceChargeOf } from '@pos/core';
import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  ChoiceGroup,
  formatBaht,
  ignoreRepeatTap,
  Notice,
  Switch,
} from '../platform/index.ts';
import { type OwnerConnection, syncNow } from '../sync/index.ts';
import styles from './tables.module.css';
import { createTablesClient } from './tables-client.ts';
import { useTask } from './use-task.ts';

const DEFAULT_RATE = '1000';
const RATES = [
  { value: '300', label: '3%' },
  { value: '500', label: '5%' },
  { value: '700', label: '7%' },
  { value: DEFAULT_RATE, label: '10%' },
] as const;
const EXAMPLE_SATANG = 50_000;

type TablesCardProps = { connection: OwnerConnection; onOpen: () => void };

/** สวิตช์ "ใช้โต๊ะ" ทางเข้าไปจัดการโต๊ะ และค่าบริการของบิลโต๊ะ */
export function TablesCard({ connection, onOpen }: TablesCardProps) {
  const client = useMemo(() => createTablesClient(connection), [connection]);
  const { busy, error, run } = useTask(connection.messageOf);
  const [state, setState] = useState<{ settings: ShopSettings; count: number } | null>(null);

  const load = () =>
    run(async () => {
      const [settings, tables] = await Promise.all([client.settings(), client.list()]);
      setState({ settings, count: tables.length });
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const save = (request: () => Promise<ShopSettings>) =>
    run(async () => {
      const settings = await request();
      setState((now) => now && { ...now, settings });
      // เครื่องนี้ใช้ค่าใหม่เลย เครื่องอื่นได้ตอนรับข้อมูลร้านรอบถัดไป
      void syncNow();
    });

  return (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      {!state && error && <Button onClick={load}>ลองใหม่</Button>}
      {state && (
        <Card>
          <div className={styles.stack}>
            <Switch
              label="ใช้โต๊ะ"
              hint="เปิดโต๊ะ สั่งเพิ่มได้หลายรอบ แล้วคิดเงินครั้งเดียว"
              checked={state.settings.usesTables}
              disabled={busy}
              onChange={(checked) => save(() => client.setUsesTables(checked))}
            />
            {state.settings.usesTables && (
              <div className={styles.item}>
                <span>{state.count === 0 ? 'ยังไม่มีโต๊ะ เพิ่มโต๊ะก่อนเริ่มใช้' : `${state.count} โต๊ะ`}</span>
                <Button
                  onClick={({ nativeEvent }) => {
                    ignoreRepeatTap(nativeEvent);
                    onOpen();
                  }}
                >
                  จัดการโต๊ะ
                </Button>
              </div>
            )}
          </div>
        </Card>
      )}
      {state?.settings.usesTables && (
        <ServiceChargeCard
          rateBp={state.settings.serviceChargeBp}
          busy={busy}
          onChange={(rateBp) => save(() => client.setServiceCharge(rateBp))}
        />
      )}
    </>
  );
}

type ServiceChargeCardProps = { rateBp: number; busy: boolean; onChange: (rateBp: number) => void };

function ServiceChargeCard({ rateBp, busy, onChange }: ServiceChargeCardProps) {
  const chargeSatang = serviceChargeOf(
    { itemsSatang: EXAMPLE_SATANG, billDiscountSatang: 0 },
    rateBp,
  );
  return (
    <Card>
      <div className={styles.stack}>
        <Switch
          label="คิดค่าบริการ"
          hint="บวกในบิลของโต๊ะให้เอง บิลหน้าร้านไม่คิด"
          checked={rateBp > 0}
          disabled={busy}
          onChange={(checked) => onChange(checked ? Number(DEFAULT_RATE) : 0)}
        />
        {rateBp > 0 && (
          <>
            <ChoiceGroup
              label="อัตราค่าบริการ"
              options={RATES}
              value={String(rateBp)}
              onChange={(value) => {
                if (!busy) onChange(Number(value));
              }}
            />
            <p className={styles.detail}>
              ตัวอย่าง อาหาร {formatBaht(EXAMPLE_SATANG)} {serviceChargeLabel(rateBp)}{' '}
              {formatBaht(chargeSatang)} ลูกค้าจ่าย {formatBaht(EXAMPLE_SATANG + chargeSatang)}
            </p>
            <Notice>ติดป้ายบอกค่าบริการให้ลูกค้าเห็นก่อนสั่ง ถ้าไม่บอกให้ชัด ลูกค้าไม่จ่ายได้</Notice>
            <p className={styles.detail}>ร้านที่จด VAT ไม่คิดค่าบริการในบิลที่มีสินค้ายกเว้น VAT</p>
          </>
        )}
      </div>
    </Card>
  );
}
