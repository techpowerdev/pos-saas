import type { Cart, DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';

/**
 * บันทึกบิลที่ทำอยู่ทับของเดิม อยู่ในเครื่องเท่านั้น ไม่ส่งขึ้นเซิร์ฟเวอร์
 * สั่งซ้อนกันโดยไม่รอได้ เบราว์เซอร์เขียนตามลำดับที่สั่ง แท็บที่ไม่มีสิทธิ์ขายได้ `tab_replaced`
 */
export function saveCart(database: DeviceDatabase, { lines, channel }: Cart): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      await database.writeState('cart', lines);
      await database.writeState('cartChannel', channel);
    }),
  );
}

/** ได้บิลว่างและกลับบ้านเมื่อยังไม่เคยบันทึก */
export function readCart(database: DeviceDatabase): Promise<Cart> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return {
        lines: (await database.readState('cart')) ?? [],
        channel: (await database.readState('cartChannel')) ?? 'takeaway',
      };
    }),
  );
}
