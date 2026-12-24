import { businessDate, formatQueueNo } from '@pos/core';
import type { DeviceDatabase } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

/** นาฬิกาข้ามวันผิดแล้วถูกแก้กลับ ต้องนับต่อจากเลขเดิมของวันนั้น จึงจำไว้มากกว่าวันเดียว */
const KEEP_DAYS = 3;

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
      const days = (await database.readState('queue')) ?? [];
      const last = (days.find((day) => day.businessDate === today)?.last ?? 0) + 1;
      const others = days.filter((day) => day.businessDate !== today);
      await database.writeState(
        'queue',
        [{ businessDate: today, last }, ...others].slice(0, KEEP_DAYS),
      );
      return formatQueueNo(register.code, last);
    }),
  );
}
