import type { QuarantinePage as Page, QuarantinedItem } from '@pos/core';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, formatBaht, Notice } from '../platform/index.ts';
import styles from './quarantine.module.css';
import { createQuarantineClient, type OwnerConnection } from './quarantine-client.ts';
import { BackHeading, QuarantineItem } from './quarantine-item.tsx';
import { countText, itemTitle, reasonOf, timeText } from './quarantine-text.ts';

export type QuarantineTotals = Pick<Page, 'billCount' | 'otherCount' | 'totalSatang'>;
type RevokedDevice = Page['revokedDevices'][number];
type View =
  | { name: 'list' }
  /** ดูทีละรายการของเครื่องที่ถูกถอด */
  | { name: 'device'; device: RevokedDevice }
  | { name: 'item'; id: string; from: RevokedDevice | null };

type QuarantinePageProps = {
  connection: OwnerConnection;
  /** ยอดรวมล่าสุดของทั้งร้าน ใช้แสดงที่เมนูและแถบแจ้ง */
  onTotals: (totals: QuarantineTotals) => void;
};

/** บิลและรายการอื่นที่ถึงเซิร์ฟเวอร์แล้วแต่ตรวจไม่ผ่าน เจ้าของตัดสินที่นี่ */
export function QuarantinePage({ connection, onTotals }: QuarantinePageProps) {
  const client = useMemo(() => createQuarantineClient(connection), [connection]);
  const { messageOf } = connection;
  const [view, setView] = useState<View>({ name: 'list' });
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const latest = useRef(0);
  const report = useRef(onTotals);
  useEffect(() => {
    report.current = onTotals;
  });

  const device = view.name === 'device' ? view.device : null;
  const deviceId = device?.deviceId;
  /** `after` คือหน้าก่อน ถ้าไม่ใส่จะเริ่มใหม่จากรายการแรก */
  const load = async (after: Page | null = null, target = deviceId) => {
    const mine = ++latest.current;
    setError(null);
    try {
      const next = await client.list({
        deviceId: target,
        cursor: after?.nextCursor ?? undefined,
      });
      if (mine !== latest.current) return;
      setPage({ ...next, items: [...(after?.items ?? []), ...next.items] });
      report.current(next);
    } catch (caught) {
      if (mine === latest.current) setError(messageOf(caught));
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดเมื่อเปิดหน้าเท่านั้น จากนั้นโหลดเมื่อกด
  useEffect(() => {
    // ออกจากหน้าก่อนได้คำตอบก็ยังต้องบอกยอดล่าสุด ไม่งั้นเมนูและแถบแจ้งค้างค่าเดิม
    load();
  }, []);

  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    await task();
    setBusy(false);
  };
  const open = (next: View) => {
    setView(next);
    setMessage(null);
  };
  /** เปลี่ยนชุดรายการ จึงเอาของเดิมออกก่อน */
  const openList = (next: RevokedDevice | null, text: string | null = null) => {
    setView(next ? { name: 'device', device: next } : { name: 'list' });
    setMessage(text);
    setPage(null);
    return load(null, next?.deviceId);
  };

  const acceptAll = ({ deviceId, lastId }: RevokedDevice) =>
    run(async () => {
      setError(null);
      setMessage(null);
      let accepted = 0;
      let failed = 0;
      try {
        for (;;) {
          const result = await client.acceptRevoked({ deviceId, lastId });
          accepted += result.accepted;
          failed += result.failed;
          if (result.remaining === 0 || result.accepted + result.failed === 0) break;
          setMessage(`รับแล้ว ${accepted} รายการ เหลืออีก ${result.remaining}`);
        }
      } catch (caught) {
        await load();
        setMessage(accepted > 0 ? `รับแล้ว ${accepted} รายการ` : null);
        setError(messageOf(caught));
        return;
      }
      const rest = failed > 0 ? ` อีก ${failed} รายการติดเรื่องอื่น ดูสาเหตุในรายการด้านล่าง` : '';
      await openList(null, `รับแล้ว ${accepted} รายการ${rest}`);
    });

  // หน้าย่อยเริ่มอ่านจากด้านบนเสมอ
  const viewKey = view.name === 'item' ? view.id : view.name;
  // biome-ignore lint/correctness/useExhaustiveDependencies: เลื่อนเมื่อเปลี่ยนหน้าย่อยเท่านั้น
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [viewKey]);

  if (view.name === 'item') {
    const { from } = view;
    return (
      <QuarantineItem
        key={view.id}
        id={view.id}
        client={client}
        messageOf={messageOf}
        onBack={(hasChanged) => {
          if (hasChanged) openList(from);
          else open(from ? { name: 'device', device: from } : { name: 'list' });
        }}
        onSettled={(text) => openList(from, text)}
      />
    );
  }

  const openItem = (id: string) => open({ name: 'item', id, from: device });
  return (
    <div className={styles.page}>
      {device ? (
        <BackHeading onBack={() => openList(null)}>ค้างจาก {device.label}</BackHeading>
      ) : (
        <h1>บิลที่ต้องตรวจ</h1>
      )}
      <div role="status">{message && <Notice icon="ok">{message}</Notice>}</div>
      {error && (
        <>
          <Notice tone="error">{error}</Notice>
          <Button disabled={busy} onClick={() => run(load)}>
            ลองใหม่
          </Button>
        </>
      )}
      {!page && !error && <p role="status">กำลังโหลด</p>}
      {page && !device && <Summary page={page} />}
      {page &&
        !device &&
        page.revokedDevices.map((revoked, index) => (
          <Card key={revoked.deviceId}>
            <div className={styles.group}>
              <h2>เครื่องที่ถอดแล้ว: {revoked.label}</h2>
              <p className={styles.detail}>
                ส่งรายการค้างมา {countText(revoked)} รวม {formatBaht(revoked.totalSatang)} บาท
                ถ้าเป็นเครื่องของร้านที่เปลี่ยนใหม่ กดรับได้เลย ถ้าเครื่องหายหรือถูกขโมย ให้ดูทีละรายการก่อน
              </p>
              <Button
                variant={index === 0 ? 'next' : 'secondary'}
                disabled={busy}
                onClick={() => acceptAll(revoked)}
              >
                {busy ? 'กำลังรับ' : `รับทั้งหมด ${countText(revoked)}`}
              </Button>
              <Button disabled={busy} onClick={() => openList(revoked)}>
                ดูทีละรายการ
              </Button>
            </div>
          </Card>
        ))}
      {page && page.items.length > 0 && <Items items={page.items} onOpen={openItem} />}
      {page && device && page.items.length === 0 && <p>ไม่มีรายการค้างจากเครื่องนี้แล้ว</p>}
      {page?.nextCursor && !error && (
        <Button disabled={busy} onClick={() => run(() => load(page))}>
          ดูเพิ่ม
        </Button>
      )}
    </div>
  );
}

function Summary({ page }: { page: Page }) {
  if (page.billCount + page.otherCount === 0) {
    return <p>ไม่มีบิลที่ต้องตรวจ ทุกบิลที่ส่งถึงระบบนับในยอดขายแล้ว</p>;
  }
  return (
    <Notice>
      {countText(page)} รวม {formatBaht(page.totalSatang)} บาท ยังไม่นับในยอดขาย ข้อมูลอยู่ครบ ไม่มีบิลหาย
    </Notice>
  );
}

type ItemsProps = { items: QuarantinedItem[]; onOpen: (id: string) => void };

function Items({ items, onOpen }: ItemsProps) {
  return (
    <Card>
      <ul className={styles.items}>
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" onClick={() => onOpen(item.id)}>
              <span className={styles.itemText}>
                <strong>{itemTitle(item)}</strong>
                <span className={styles.detail}>
                  {timeText(item.occurredAt ?? item.receivedAt, item.receivedAt)}
                  {item.staffName && ` ${item.staffName}`}
                </span>
                <span className={styles.reason}>{reasonOf(item).title}</span>
              </span>
              {item.totalSatang !== null && <strong>{formatBaht(item.totalSatang)}</strong>}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
