import type { Cart, CartLine, CartPayment, DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';

export const EMPTY_CART: Cart = { lines: [], channel: 'takeaway', discount: null, approval: null };

/** สินค้าชั่งน้ำหนักหนึ่งแถวนับเป็นหนึ่ง */
export const piecesInCart = (lines: readonly CartLine[]): number =>
  lines.reduce((total, line) => total + (line.sellBy === 'weight' ? 1 : line.qtyMilli / 1000), 0);

/** เรียกใน transaction ที่ตรวจ `requireSaleTab` แล้ว */
async function writeCart(database: DeviceDatabase, cart: Cart): Promise<void> {
  const { lines, channel, discount, approval } = cart;
  await database.writeState('cart', lines);
  await database.writeState('cartChannel', channel);
  await database.writeState('cartDiscount', { discount, approval });
}

/** เรียกใน transaction ที่ตรวจเครื่องแล้ว */
export async function readPaymentRows(database: DeviceDatabase): Promise<readonly CartPayment[]> {
  // แอปรุ่นก่อนล้างบิลโดยไม่ล้างยอดที่รับ บิลถัดไปต้องไม่ได้ยอดนั้นไป
  if (!(await database.readState('cart'))?.length) return [];
  return (await database.readState('cartPayments')) ?? [];
}

/** เรียกใน transaction ที่ตรวจเครื่องแล้ว */
export async function readCartRows(database: DeviceDatabase): Promise<Cart> {
  const saved = await database.readState('cartDiscount');
  const lines = (await database.readState('cart')) ?? [];
  return {
    lines,
    channel: (await database.readState('cartChannel')) ?? 'takeaway',
    // แอปรุ่นก่อนล้างบิลโดยไม่ล้างส่วนลด บิลถัดไปต้องไม่ถูกลดตาม
    discount: (lines.length > 0 && saved?.discount) || null,
    approval: saved?.approval ?? null,
  };
}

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
      return readPaymentRows(database);
    }),
  );
}

/** แทนบิลที่ทำอยู่ด้วยบิลที่ยังไม่ได้รับเงิน เรียกใน transaction ที่ตรวจ `requireSaleTab` แล้ว */
export async function putUnpaidCart(database: DeviceDatabase, cart: Cart): Promise<void> {
  await writeCart(database, cart);
  await database.writeState('cartPayments', []);
}

/** เรียกใน transaction ที่บันทึกบิลแล้ว */
export const clearCart = (database: DeviceDatabase) => putUnpaidCart(database, EMPTY_CART);

/** ได้บิลว่าง กลับบ้าน และไม่ลดเมื่อยังไม่เคยบันทึก */
export function readCart(database: DeviceDatabase): Promise<Cart> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return readCartRows(database);
    }),
  );
}
