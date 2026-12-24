import type { CatalogProduct, StockKind } from '@pos/core';
import { type DeviceDatabase, type LocalStock, onHandOf, recordOperations } from '../sync/index.ts';
import type { CatalogClient } from './connection.ts';

/** คนที่ใช้เครื่องขายอยู่ กลุ่ม account เป็นคนส่งมาให้ `null` คือมือถือเจ้าของที่ไม่ได้จับคู่ */
export type StockWorker = {
  id: string;
  role: 'owner' | 'cashier';
  /** ขอ PIN เจ้าของ คืนรหัสเจ้าของ หรือ `null` เมื่อไม่อนุมัติ */
  askOwner: (title: string) => Promise<string | null>;
};

/** ที่มาของยอดและที่บันทึก เครื่องขายใช้ข้อมูลในเครื่องเสมอ มือถือที่ไม่ได้จับคู่ใช้เซิร์ฟเวอร์ */
export type StockSource =
  | { type: 'device'; database: DeviceDatabase; stock: LocalStock | null; worker: StockWorker }
  | { type: 'server' };

/** `null` คือยังไม่รู้ยอด */
export function onHandFrom(
  source: StockSource | null,
  { id, onHandMilli }: Pick<CatalogProduct, 'id' | 'onHandMilli'>,
): number | null {
  if (source?.type === 'server') return onHandMilli;
  return source?.stock ? onHandOf(source.stock, id) : null;
}

export type StockChange = { kind: StockKind; productId: string; qtyMilli: number };

/**
 * บันทึกการปรับหนึ่งครั้ง กดซ้ำด้วยค่าเดิมใช้รหัสเดิม จึงไม่ได้สองรายการ
 * คืนยอดใหม่จากเซิร์ฟเวอร์ `null` คือบันทึกในเครื่องแล้ว ยอดในเครื่องเปลี่ยนเอง
 */
export async function saveStockChange(
  source: StockSource,
  client: CatalogClient,
  attempt: { id: string; occurredAt: string; approvedBy: string | null },
  change: StockChange,
): Promise<number | null> {
  const { id, occurredAt, approvedBy } = attempt;
  if (source.type === 'server') return (await client.moveStock({ id, ...change })).onHandMilli;
  await recordOperations(source.database, [
    {
      opId: id,
      type: 'stock.move',
      entityId: id,
      occurredAt,
      payload: { ...change, staffId: source.worker.id, approvedBy },
    },
  ]);
  return null;
}
