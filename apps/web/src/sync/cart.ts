import type { Cart, CartPayment, DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';

export const EMPTY_CART: Cart = { lines: [], channel: 'takeaway', discount: null, approval: null };

/**
 * บันทึกบิลที่ทำอยู่ทับของเดิม อยู่ในเครื่องเท่านั้น ไม่ส่งขึ้นเซิร์ฟเวอร์
 * สั่งซ้อนกันโดยไม่รอได้ เบราว์เซอร์เขียนตามลำดับที่สั่ง แท็บที่ไม่มีสิทธิ์ขายได้ `tab_replaced`
 */
export function saveCart(database: DeviceDatabase, cart: Cart): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      await writeCart(database, cart);
    }),
  );
}

/** เรียกใน transaction ที่ตรวจสิทธิ์ของแท็บแล้ว */
async function writeCart(database: DeviceDatabase, cart: Cart): Promise<void> {
  const { lines, channel, discount, approval } = cart;
  await database.writeState('cart', lines);
  await database.writeState('cartChannel', channel);
  await database.writeState('cartDiscount', { discount, approval });
}

/** บันทึกยอดที่รับแล้วทั้งชุดพร้อมบิล เปิดแอปใหม่จึงได้ยอดที่ตรงกับบิลเสมอ นับว่ารับแล้วเมื่อสำเร็จเท่านั้น */
export function savePayments(
  database: DeviceDatabase,
  cart: Cart,
  payments: readonly CartPayment[],
): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      await writeCart(database, cart);
      await database.writeState('cartPayments', payments);
    }),
  );
}

export function readPayments(database: DeviceDatabase): Promise<readonly CartPayment[]> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      // แอปรุ่นก่อนล้างบิลโดยไม่ล้างยอดที่รับ บิลถัดไปต้องไม่ได้ยอดนั้นไป
      if (!(await database.readState('cart'))?.length) return [];
      return (await database.readState('cartPayments')) ?? [];
    }),
  );
}

/** เรียกใน transaction ที่บันทึกบิลแล้ว */
export async function clearCart(database: DeviceDatabase): Promise<void> {
  await writeCart(database, EMPTY_CART);
  await database.writeState('cartPayments', []);
}

/** ได้บิลว่าง กลับบ้าน และไม่ลดเมื่อยังไม่เคยบันทึก */
export function readCart(database: DeviceDatabase): Promise<Cart> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      const saved = await database.readState('cartDiscount');
      const lines = (await database.readState('cart')) ?? [];
      return {
        lines,
        channel: (await database.readState('cartChannel')) ?? 'takeaway',
        // แอปรุ่นก่อนล้างบิลโดยไม่ล้างส่วนลด บิลถัดไปต้องไม่ถูกลดตาม
        discount: (lines.length > 0 && saved?.discount) || null,
        approval: saved?.approval ?? null,
      };
    }),
  );
}
