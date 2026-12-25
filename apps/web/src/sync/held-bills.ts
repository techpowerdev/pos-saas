import { EMPTY_CART, readCartRows, writeCart } from './cart.ts';
import type { Cart, DeviceDatabase, HeldBill, NewOperation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';

/** ทุกใบอยู่ในแถวเดียวและเขียนใหม่ทั้งแถวทุกครั้ง */
export const MAX_HELD_BILLS = 50;

const readRows = async (database: DeviceDatabase) => (await database.readState('heldBills')) ?? [];

/** เรียงจากเก่าสุด */
export function readHeldBills(database: DeviceDatabase): Promise<readonly HeldBill[]> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, async () => {
      await database.requireDevice();
      return readRows(database);
    }),
  );
}

/** พักบิลและล้างบิลที่ทำอยู่ในครั้งเดียว คืนบิลที่ทำอยู่หลังพัก สั่งซ้ำด้วยรหัสเดิมได้บิลเดียว */
export function holdBill(database: DeviceDatabase, bill: HeldBill): Promise<Cart> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      const held = await readRows(database);
      if (held.some(({ id }) => id === bill.id)) return readCartRows(database);
      if (held.length >= MAX_HELD_BILLS) throw new LocalError('too_many_held_bills');
      await database.writeState('heldBills', [...held, bill]);
      await writeCart(database, EMPTY_CART);
      return EMPTY_CART;
    }),
  );
}

/**
 * เอาบิลที่พักกลับมาเป็นบิลที่ทำอยู่ในครั้งเดียว และพัก `current` แทนถ้ามี คืนบิลที่ทำอยู่หลังเรียก
 * บิลที่ไม่อยู่ในรายการแล้วคือเรียกสำเร็จไปก่อนหน้า สั่งซ้ำจึงได้บิลเดิม
 */
export function recallBill(
  database: DeviceDatabase,
  billId: string,
  current: HeldBill | null,
): Promise<Cart> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireSaleTab();
      const held = await readRows(database);
      const wanted = held.find(({ id }) => id === billId);
      if (!wanted) return readCartRows(database);
      const rest = held.filter(({ id }) => id !== billId);
      await database.writeState('heldBills', current ? [...rest, current] : rest);
      const { id: _id, heldAt: _heldAt, ...cart } = wanted;
      await writeCart(database, cart);
      return cart;
    }),
  );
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
