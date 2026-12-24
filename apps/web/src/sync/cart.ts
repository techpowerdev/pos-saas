import type { CartLine, DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';

/**
 * บันทึกบิลที่ทำอยู่ทับของเดิม อยู่ในเครื่องเท่านั้น ไม่ส่งขึ้นเซิร์ฟเวอร์
 * สั่งซ้อนกันโดยไม่รอได้ เบราว์เซอร์เขียนตามลำดับที่สั่ง แท็บที่ไม่มีสิทธิ์ขายได้ `tab_replaced`
 */
export function saveCart(database: DeviceDatabase, lines: readonly CartLine[]): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      await database.writeState('cart', lines);
    }),
  );
}

/** ได้บิลว่างเมื่อยังไม่เคยบันทึก */
export function readCart(database: DeviceDatabase): Promise<readonly CartLine[]> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return (await database.readState('cart')) ?? [];
    }),
  );
}
