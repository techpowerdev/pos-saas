import { useEffect, useMemo, useState } from 'react';
import { Button, Card, ignoreRepeatTap, Notice, Switch } from '../platform/index.ts';
import { type OwnerConnection, syncNow } from '../sync/index.ts';
import styles from './tables.module.css';
import { createTablesClient } from './tables-client.ts';
import { useTask } from './use-task.ts';

type TablesCardProps = { connection: OwnerConnection; onOpen: () => void };

/** สวิตช์ "ใช้โต๊ะ" และทางเข้าไปจัดการโต๊ะ */
export function TablesCard({ connection, onOpen }: TablesCardProps) {
  const client = useMemo(() => createTablesClient(connection), [connection]);
  const { busy, error, run } = useTask(connection.messageOf);
  const [state, setState] = useState<{ usesTables: boolean; count: number } | null>(null);

  const load = () =>
    run(async () => {
      const [{ usesTables }, tables] = await Promise.all([client.settings(), client.list()]);
      setState({ usesTables, count: tables.length });
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const change = (checked: boolean) =>
    run(async () => {
      const { usesTables } = await client.setUsesTables(checked);
      setState((now) => now && { ...now, usesTables });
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
              checked={state.usesTables}
              disabled={busy}
              onChange={change}
            />
            {state.usesTables && (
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
    </>
  );
}
