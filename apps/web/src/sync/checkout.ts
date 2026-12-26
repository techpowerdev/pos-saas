import {
  formatDocumentNo,
  type OrderCreate,
  orderCreateSchema,
  paymentTotals,
  usesQueue,
} from '@pos/core';
import { clearCart } from './cart.ts';
import type { DeviceDatabase, Operation } from './database.ts';
import { recordWithDocument } from './document-number.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { buildOrder, type Checkout } from './order.ts';
import { takeQueueNo } from './queue-no.ts';
import { ticketTables } from './ticket-rows.ts';
import { closeTicket, requirePayableTable } from './tickets.ts';

/** สิ่งที่หน้าปิดบิลแล้วแสดง */
export type ClosedBill = Pick<OrderCreate, 'channel' | 'queueNo' | 'totalSatang'> & {
  /** รหัสงานในเครื่อง ใช้เปิดใบเสร็จของบิลนี้ */
  opId: string;
  /** เช่น `R01A-000593` */
  documentNo: string;
  changeSatang: number;
  /** `null` คือไม่ใช่บิลของโต๊ะ */
  tableName: string | null;
};

function describeBill({ opId, payload, document }: Operation): ClosedBill {
  const order = orderCreateSchema.safeParse(payload);
  if (!order.success || !document) throw new LocalError('operation_conflict');
  const { channel, queueNo, totalSatang, payments, table } = order.data;
  return {
    opId,
    channel,
    queueNo,
    totalSatang,
    documentNo: formatDocumentNo(document.prefix, document.docNo),
    changeSatang: paymentTotals(totalSatang, payments).changeSatang,
    tableName: table?.name ?? null,
  };
}

/** `null` คือบิลของรหัสงานนี้ไม่ได้ถูกบันทึก */
export function readClosedBill(database: DeviceDatabase, opId: string): Promise<ClosedBill | null> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      const operation = await database.operations.get({ opId });
      return operation ? describeBill(operation) : null;
    }),
  );
}

/**
 * ปิดบิลในการบันทึกเดียว: เลขคิว เลขบิล งาน `order.create` ล้างบิลที่ทำอยู่ และจดว่าโต๊ะจ่ายรายการไหนแล้ว ได้ครบหรือไม่ได้เลย
 * บอกว่าปิดแล้วได้หลังฟังก์ชันนี้สำเร็จเท่านั้น สั่งซ้ำด้วยคำขอเดิมได้บิลเดิม
 */
export function closeBill(database: DeviceDatabase, checkout: Checkout): Promise<ClosedBill> {
  const { operations, shops, registers, taxProfiles, products } = database;
  const tables = [...ticketTables(database), shops, registers, taxProfiles, products];
  return withLocalErrors(() =>
    database.transaction('rw', tables, async () => {
      await database.requireSaleTab();
      const { opId, orderId, soldAt } = checkout;
      const existing = await operations.get({ opId });
      if (existing) return describeBill(existing);

      const table = await requirePayableTable(database, checkout.table, checkout.cart);
      const shift = await database.readState('shift');
      if (!shift) throw new LocalError('no_shift');
      const shop = await shops.toCollection().first();
      const context = await database.readState('context');
      if (!shop || !context) throw new LocalError('invalid_data');
      const tracked = new Set<string>();
      for (const product of await products.bulkGet(checkout.cart.lines.map((l) => l.productId))) {
        if (product?.trackStock) tracked.add(product.id);
      }
      const facts = {
        shop,
        taxProfiles: await taxProfiles.toArray(),
        vatRates: context.vatRates,
        shiftId: shift.id,
        queueNo: usesQueue(shop) && !table ? await takeQueueNo(database, new Date(soldAt)) : null,
        tracksStock: (productId: string) => tracked.has(productId),
      };
      const recorded = await recordWithDocument(database, {
        opId,
        docType: 'receipt',
        build: (document) => {
          const payload = {
            ...buildOrder(checkout, { ...facts, document }),
            // เซิร์ฟเวอร์รู้จากช่องนี้ว่าโต๊ะจ่ายรายการไหนไปแล้ว
            ...(table && { ticketItems: [...table.items] }),
          };
          // บิลที่เซิร์ฟเวอร์อ่านไม่ได้จะถูกกัก จึงต้องหยุดตั้งแต่ก่อนออกเลข
          const parsed = orderCreateSchema.safeParse(payload);
          if (!parsed.success) throw new LocalError('invalid_data', { cause: parsed.error });
          return [{ opId, type: 'order.create', entityId: orderId, occurredAt: soldAt, payload }];
        },
        alsoWrite: async () => {
          await clearCart(database);
          if (table) await closeTicket(database, table, orderId);
        },
      });
      const [operation] = recorded.operations;
      if (!operation) throw new LocalError('storage_failed');
      return describeBill(operation);
    }),
  );
}
