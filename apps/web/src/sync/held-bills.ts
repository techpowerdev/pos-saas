import { clearCart, EMPTY_CART, putUnpaidCart, readCartRows, readPaymentRows } from './cart.ts';
import type { Cart, DeviceDatabase, HeldBill, NewOperation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';

/** ทุกใบอยู่ในแถวเดียวและเขียนใหม่ทั้งแถวทุกครั้ง */
export const MAX_HELD_BILLS = 50;

const readRows = async (database: DeviceDatabase) => (await database.readState('heldBills')) ?? [];

/** เงินที่รับแล้วต้องไม่ค้างในบิลที่มองไม่เห็น และต้องไม่ติดไปกับบิลอื่น */
async function requireUnpaid(database: DeviceDatabase): Promise<void> {
  // บิลของโต๊ะต้องกลับไปอยู่กับโต๊ะ ไม่ใช่กับบิลที่พัก
  if (await database.readState('cartTable')) throw new LocalError('ticket_changed');
  if ((await readPaymentRows(database)).length > 0) throw new LocalError('cart_has_payments');
}

/** เรียงจากเก่าสุด */
export function readHeldBills(database: DeviceDatabase): Promise<readonly HeldBill[]> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return readRows(database);
    }),
  );
}

/**
 * ใช้เมื่อสั่งซ้ำงานที่สำเร็จไปแล้ว ครั้งก่อนเบราว์เซอร์อาจบอกว่าล้ม จอที่ฟังแถวนี้อยู่จึงยังไม่รู้
 * เขียนค่าเดิมเพื่อให้จออ่านใหม่ เขียนไม่ได้ก็ไม่เป็นไร เพราะข้อมูลถูกอยู่แล้ว
 */
async function announceHeldBills(database: DeviceDatabase): Promise<void> {
  try {
    await database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      await database.writeState('heldBills', await readRows(database));
    });
  } catch {
    // จออ่านใหม่เองเมื่อบิลที่พักเปลี่ยนครั้งถัดไป
  }
}

/** พักบิลและล้างบิลที่ทำอยู่ในครั้งเดียว คืนบิลที่ทำอยู่หลังพัก สั่งซ้ำด้วยรหัสเดิมได้บิลเดียว */
export async function holdBill(database: DeviceDatabase, bill: HeldBill): Promise<Cart> {
  let isRepeat = false;
  const cart = await withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      const held = await readRows(database);
      isRepeat = held.some(({ id }) => id === bill.id);
      if (isRepeat) return readCartRows(database);
      await requireUnpaid(database);
      if (held.length >= MAX_HELD_BILLS) throw new LocalError('too_many_held_bills');
      await database.writeState('heldBills', [...held, bill]);
      await clearCart(database);
      return EMPTY_CART;
    }),
  );
  if (isRepeat) await announceHeldBills(database);
  return cart;
}

/**
 * เอาบิลที่พักกลับมาเป็นบิลที่ทำอยู่ในครั้งเดียว และพัก `current` แทนถ้ามี คืนบิลที่ทำอยู่หลังเรียก
 * บิลที่ไม่อยู่ในรายการแล้วคือเรียกสำเร็จไปก่อนหน้า สั่งซ้ำจึงได้บิลเดิม
 */
export async function recallBill(
  database: DeviceDatabase,
  billId: string,
  current: HeldBill | null,
): Promise<Cart> {
  let isRepeat = false;
  const cart = await withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      const held = await readRows(database);
      const wanted = held.find(({ id }) => id === billId);
      isRepeat = !wanted;
      if (!wanted) return readCartRows(database);
      await requireUnpaid(database);
      const rest = held.filter(({ id }) => id !== billId);
      await database.writeState('heldBills', current ? [...rest, current] : rest);
      const { id: _id, heldAt: _heldAt, ...cart } = wanted;
      await putUnpaidCart(database, cart);
      return cart;
    }),
  );
  if (isRepeat) await announceHeldBills(database);
  return cart;
}

/**
 * ลบบิลที่พักพร้อมบันทึกประวัติในครั้งเดียว กู้คืนไม่ได้
 * `operation.entityId` คือรหัสบิลที่พัก สั่งซ้ำด้วยงานเดิมได้ประวัติเดียว
 */
export function discardHeldBill(database: DeviceDatabase, operation: NewOperation): Promise<void> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, database.operations, async () => {
      await database.requireSaleTab();
      const held = await readRows(database);
      const rest = held.filter(({ id }) => id !== operation.entityId);
      // ไม่มีบิลให้ลบและไม่เคยบันทึกงานนี้ ถ้าปล่อยไป ประวัติจะบอกว่าลบสิ่งที่ไม่ได้ลบ
      if (
        rest.length === held.length &&
        !(await database.operations.get({ opId: operation.opId }))
      ) {
        throw new LocalError('operation_conflict');
      }
      await database.writeState('heldBills', rest);
      await addOperations(database, [operation]);
    }),
  );
}
