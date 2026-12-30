import { stockPullSchema } from '@pos/core';
import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import type { DeviceDatabase } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { type LocalStock, localStock } from './stock-on-hand.ts';

export { type LocalStock, onHandOf, type UnsentStock } from './stock-on-hand.ts';

/** เวลาของยอดที่มี ใช้ดึงเฉพาะที่เปลี่ยน `null` คือต้องขอทั้งหมด */
export function readStockTime(database: DeviceDatabase): Promise<string | null> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      if (await database.readState('stockRecheck')) return null;
      return (await database.readState('stock'))?.serverTime ?? null;
    }),
  );
}

/** รับเฉพาะยอดที่ใหม่กว่าที่มี อีกแท็บหรือคำตอบที่มาช้าจึงไม่เขียนยอดเก่าทับ */
export function applyStock(
  database: DeviceDatabase,
  response: unknown,
  isFull: boolean,
): Promise<void> {
  return withLocalErrors(async () => {
    const parsed = stockPullSchema.safeParse(response);
    if (!parsed.success) throw new LocalError('invalid_data', { cause: parsed.error });
    const { deviceId, serverTime, lastSeq, balances } = parsed.data;
    const changed = Object.fromEntries(
      balances.map(({ productId, onHandMilli }) => [productId, onHandMilli]),
    );
    await database.transaction('rw', database.state, async () => {
      const device = await database.requireActiveDevice();
      if (deviceId !== device.deviceId) throw new LocalError('wrong_device');
      const current = await database.readState('stock');
      if (current && Date.parse(serverTime) <= Date.parse(current.serverTime)) return;
      const onHand = isFull ? changed : { ...current?.onHand, ...changed };
      await database.writeState('stock', { serverTime, lastSeq, onHand });
      if (isFull) await database.state.delete('stockRecheck');
    });
  });
}

/** ยอดบนจอจากข้อมูลในเครื่อง ไม่ถามเซิร์ฟเวอร์ */
function readLocalStock(database: DeviceDatabase): Promise<LocalStock> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const snapshot = await database.readState('stock');
      const oldestUnsent = await database.operations.orderBy('pendingSeq').first();
      const from = Math.min((snapshot?.lastSeq ?? 0) + 1, oldestUnsent?.seq ?? Infinity);
      const operations = await database.operations.where('seq').aboveOrEqual(from).toArray();
      return localStock(snapshot, operations);
    }),
  );
}

/** ยอดคงเหลือที่ปรับเองเมื่อขาย ปรับ หรือได้ยอดใหม่ รวมถึงจากแท็บอื่น `null` คือยังอ่านไม่เสร็จหรืออ่านไม่ได้ */
export function useLocalStock(database: DeviceDatabase | null): LocalStock | null {
  const [stock, setStock] = useState<LocalStock | null>(null);
  useEffect(() => {
    setStock(null);
    if (!database) return;
    // ต้องเป็น async ไม่งั้น Dexie ตามคำสั่ง await ข้างในไม่ได้ และปิด transaction ก่อนอ่านเสร็จ
    const watching = liveQuery(async () => readLocalStock(database)).subscribe({
      next: setStock,
      error: () => setStock(null),
    });
    return () => watching.unsubscribe();
  }, [database]);
  return stock;
}
