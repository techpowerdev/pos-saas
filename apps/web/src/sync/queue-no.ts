import { businessDate, formatQueueNo } from '@pos/core';
import type { DeviceDatabase } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

/**
 * ออกเลขคิวถัดไปของจุดคิดเงินนี้ เริ่มที่ 1 ทุกวันที่ขาย (ADR B3-01)
 * ต้องเรียกใน transaction ที่ปิดบิล ซึ่งเปิด `state` `shops` และ `registers` ไว้ด้วย บิลที่บันทึกไม่สำเร็จจึงไม่กินเลข
 */
export function takeQueueNo(database: DeviceDatabase, soldAt: Date): Promise<string> {
  const { state, shops, registers } = database;
  return withLocalErrors(() =>
    database.transaction('rw', state, shops, registers, async () => {
      const { registerId } = await database.requireActiveDevice();
      const shop = await shops.toCollection().first();
      const register = await registers.get(registerId);
      if (!shop || !register) throw new LocalError('invalid_data');
      const today = businessDate({
        at: soldAt,
        timeZone: shop.timezone,
        dayCutover: shop.dayCutover,
      });
      const queue = await database.readState('queue');
      const last = (queue?.businessDate === today ? queue.last : 0) + 1;
      await database.writeState('queue', { businessDate: today, last });
      return formatQueueNo(register.code, last);
    }),
  );
}
