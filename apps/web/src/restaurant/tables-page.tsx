import { type DiningTable, MAX_TABLES } from '@pos/core';
import { useEffect, useMemo, useState } from 'react';
import { Button, Card, Dialog, Icon, ignoreRepeatTap, Notice } from '../platform/index.ts';
import { type OwnerConnection, syncNow } from '../sync/index.ts';
import { AddTablesForm, EditTableForm } from './table-forms.tsx';
import styles from './tables.module.css';
import { codeOf, createTablesClient, type TableValues } from './tables-client.ts';
import { useTask } from './use-task.ts';

type TablesPageProps = { connection: OwnerConnection; onBack: () => void };

type Open =
  | { type: 'add' }
  /** `table` คือค่าที่เห็นตอนเริ่มแก้ */
  | { type: 'edit' | 'archive'; table: DiningTable };

const isSame = (a: TableValues, b: TableValues) => a.name === b.name && a.zone === b.zone;

/** เพิ่ม แก้ เรียง และเลิกใช้โต๊ะ */
export function TablesPage({ connection, onBack }: TablesPageProps) {
  const client = useMemo(() => createTablesClient(connection), [connection]);
  const { busy, error, setError, run } = useTask(connection.messageOf);
  const [tables, setTables] = useState<DiningTable[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);

  const load = async () => {
    const latest = await client.list();
    setTables(latest);
    return latest;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    run(async () => void (await load()));
  }, []);

  const show = (next: Open | null) => {
    setError(null);
    setOpen(next);
  };
  /** เครื่องนี้ได้โต๊ะใหม่เลย เครื่องอื่นได้ตอนรับข้อมูลร้านรอบถัดไป */
  const finish = () => {
    void syncNow();
    show(null);
  };

  /**
   * มีคนแก้ก่อน หรือคำสั่งก่อนหน้าสำเร็จแล้วแต่คำตอบไม่กลับมา
   * ถ้าผลเป็นอย่างที่ต้องการแล้วถือว่าสำเร็จ ไม่อย่างนั้นให้ผู้ใช้เห็นค่าล่าสุดก่อนกดอีกครั้ง
   */
  const change = (
    table: DiningTable,
    work: () => Promise<unknown>,
    isDone: (latest: DiningTable | undefined) => boolean,
  ) =>
    run(async () => {
      try {
        await work();
      } catch (caught) {
        if (!['table_changed', 'table_not_found'].includes(codeOf(caught) ?? '')) throw caught;
        const latest = (await load()).find(({ id }) => id === table.id);
        if (isDone(latest)) return finish();
        if (!latest) show(null);
        else setOpen((now) => (now && 'table' in now ? { ...now, table: latest } : now));
        throw caught;
      }
      await load();
      finish();
    });

  const moveUp = (index: number) =>
    run(async () => {
      const ids = tables?.map(({ id }) => id) ?? [];
      const [moved] = ids.splice(index, 1);
      if (!moved) return;
      ids.splice(index - 1, 0, moved);
      try {
        setTables(await client.order(ids));
        void syncNow();
      } catch (caught) {
        if (codeOf(caught) === 'table_changed') await load();
        throw caught;
      }
    });

  const notice = error && <Notice tone="error">{error}</Notice>;

  return (
    <>
      <header className={styles.heading}>
        <Button variant="plain" onClick={onBack}>
          <Icon name="back" />
          ร้าน
        </Button>
        <h1>จัดการโต๊ะ</h1>
      </header>
      {!open && notice}
      {!tables && !error && <p role="status">กำลังเปิดรายการโต๊ะ</p>}
      {!tables && error && (
        <Button onClick={() => run(async () => void (await load()))}>ลองใหม่</Button>
      )}
      {tables?.length === 0 && <p className={styles.empty}>ยังไม่มีโต๊ะ เพิ่มเป็นช่วงได้ในครั้งเดียว</p>}
      {tables && tables.length > 0 && (
        <Card>
          <ul className={styles.rows}>
            {tables.map((table, index) => (
              <li key={table.id} className={styles.row}>
                <span className={styles.name}>
                  <strong>{table.name}</strong>
                  {table.zone && <span>{table.zone}</span>}
                </span>
                <Button
                  size="small"
                  disabled={busy || index === 0}
                  aria-label={`เลื่อนขึ้น ${table.name}`}
                  onClick={() => moveUp(index)}
                >
                  เลื่อนขึ้น
                </Button>
                <Button
                  size="small"
                  disabled={busy}
                  aria-label={`แก้ ${table.name}`}
                  onClick={() => show({ type: 'edit', table })}
                >
                  แก้
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {tables && (
        <>
          <Button
            disabled={busy || tables.length >= MAX_TABLES}
            onClick={() => show({ type: 'add' })}
          >
            <Icon name="plus" />
            เพิ่มโต๊ะ
          </Button>
          <p className={styles.detail}>
            มีโต๊ะได้ไม่เกิน {MAX_TABLES} โต๊ะ เครื่องที่ไม่มีเน็ตจะเห็นรายการเดิมจนกว่าจะต่อเน็ต
          </p>
        </>
      )}

      {open?.type === 'add' && tables && (
        <Dialog title="เพิ่มโต๊ะ" onClose={() => show(null)}>
          <AddTablesForm
            tables={tables}
            busy={busy}
            notice={notice}
            onSubmit={(added) =>
              run(async () => {
                try {
                  setTables(await client.add(added));
                } catch (caught) {
                  // ครั้งก่อนสำเร็จแล้วแต่คำตอบหาย ปิดฟอร์มให้เห็นรายการจริงคู่กับข้อความ
                  if (codeOf(caught) === 'tables_already_added') {
                    await load();
                    finish();
                  }
                  throw caught;
                }
                finish();
              })
            }
          />
        </Dialog>
      )}
      {open?.type === 'edit' && (
        <Dialog title={`แก้ ${open.table.name}`} onClose={() => show(null)}>
          <EditTableForm
            table={open.table}
            busy={busy}
            notice={notice}
            onSubmit={(values) =>
              change(
                open.table,
                () => client.edit(open.table, values),
                (latest) => latest !== undefined && isSame(latest, values),
              )
            }
          />
          <Button
            variant="danger"
            disabled={busy}
            onClick={({ nativeEvent }) => {
              ignoreRepeatTap(nativeEvent);
              show({ type: 'archive', table: open.table });
            }}
          >
            เลิกใช้โต๊ะนี้
          </Button>
        </Dialog>
      )}
      {open?.type === 'archive' && (
        <Dialog title={`เลิกใช้ ${open.table.name}`} onClose={() => show(null)}>
          <p>โต๊ะนี้หายจากหน้าขาย บิลเก่าไม่เปลี่ยน ถ้าโต๊ะยังมีลูกค้าอยู่ คิดเงินต่อได้จนปิดบิล</p>
          {notice}
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              change(
                open.table,
                () => client.archive(open.table),
                (latest) => latest === undefined,
              )
            }
          >
            เลิกใช้
          </Button>
        </Dialog>
      )}
    </>
  );
}
