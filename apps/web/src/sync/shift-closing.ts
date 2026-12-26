import {
  type CashMovementTotals,
  discountTotals,
  expectedCash,
  formatDocumentNo,
  type OrderCreate,
  orderCreateSchema,
  type ShiftClose,
  type ShiftSales,
  shiftCloseSchema,
  shiftOpenSchema,
  stockMoveSchema,
  sumCashMovements,
  sumCashRefunds,
  sumShiftSales,
} from '@pos/core';
import { readPaymentRows } from './cart.ts';
import { type CashMovement, readMovement } from './cash-movements.ts';
import type { DeviceDatabase, OpenShift, Operation, ShiftCount } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';
import { describeRefund, type LocalRefund } from './refund.ts';
import { lastShiftClose, nameOf, openShiftSeq } from './shift.ts';
import { newShiftClose, type ShiftClosing } from './shift-close.ts';
import { ticketTables } from './ticket-rows.ts';
import { canLeaveTables } from './tickets.ts';

/** การใช้ PIN เจ้าของหนึ่งครั้ง งานใหม่ที่ให้เจ้าของอนุมัติต้องเพิ่มที่นี่และใน `buildReport` */
export type OwnerApproval = {
  opId: string;
  /** แบบ ISO 8601 */
  at: string;
  /** `null` เมื่อไม่มีชื่อในเครื่องแล้ว */
  approverName: string | null;
} & (
  | {
      type: 'discount';
      /** `null` เมื่อไม่รู้เลข */
      documentNo: string | null;
      discountSatang: number;
    }
  | {
      type: 'stock_count';
      /** `null` เมื่อไม่มีสินค้านี้ในเครื่องแล้ว */
      product: { name: string; unitName: string } | null;
      qtyMilli: number;
    }
  | {
      type: 'refund';
      /** เลขใบคืนเงิน `null` เมื่อไม่รู้เลข */
      documentNo: string | null;
      totalSatang: number;
    }
);

/** ยอดของกะที่คิดจากงานในเครื่อง */
export type ShiftReport = {
  openingFloatSatang: number;
  sales: ShiftSales;
  cash: CashMovementTotals;
  /** เรียงจากเก่าสุด */
  movements: CashMovement[];
  /** ใบคืนเงินทุกวิธีที่ทำในกะนี้ บิลเดิมอาจขายในกะอื่น เรียงจากเก่าสุด */
  refunds: LocalRefund[];
  cashRefundsSatang: number;
  expectedSatang: number;
  approvals: OwnerApproval[];
};

export type CountResult = { report: ShiftReport; count: ShiftCount };

export type ClosedShift = {
  opened: Pick<OpenShift, 'openedAt'> & { byName: string | null };
  closing: ShiftClose & { byName: string | null };
  report: ShiftReport;
};

const REPORTED_TYPES = ['order.create', 'stock.move', 'cash.move', 'refund.create'];

/** `null` คือไม่ได้ให้เจ้าของอนุมัติ งานที่อ่านไม่ได้ก็ข้าม เพราะไม่เกี่ยวกับเงิน จึงไม่ควรกันการปิดกะ */
async function stockApproval(
  database: DeviceDatabase,
  { opId, occurredAt, payload }: Operation,
): Promise<OwnerApproval | null> {
  const move = stockMoveSchema.safeParse(payload).data;
  if (!move?.approvedBy) return null;
  const product = await database.products.get(move.productId);
  return {
    type: 'stock_count',
    opId,
    at: occurredAt,
    approverName: await nameOf(database, move.approvedBy),
    product: product ? { name: product.name, unitName: product.unitName } : null,
    qtyMilli: move.qtyMilli,
  };
}

/**
 * รวมบิล ใบคืนเงิน และเงินเข้า-ออกทุกรายการของกะ ทั้งที่ยังไม่ส่งและที่ถูกกัก เพราะเงินอยู่ในลิ้นชักแล้ว (ADR D2-01)
 * บิลหรือรายการที่อ่านไม่ได้แม้รายการเดียวทำให้ยอดผิด จึงหยุดแทนการเดา
 */
async function buildReport(
  database: DeviceDatabase,
  shift: Pick<OpenShift, 'id' | 'openingFloatSatang'>,
  beforeSeq = Number.POSITIVE_INFINITY,
): Promise<ShiftReport> {
  const operations = await database.operations
    .where('seq')
    .between(await openShiftSeq(database, shift.id), beforeSeq, false, false)
    .filter(({ type }) => REPORTED_TYPES.includes(type))
    .toArray();
  const orders: OrderCreate[] = [];
  const approvals: OwnerApproval[] = [];
  const movements: CashMovement[] = [];
  const refunds: LocalRefund[] = [];
  for (const operation of operations) {
    const { opId, type, payload, document } = operation;
    if (type === 'stock.move') {
      const approval = await stockApproval(database, operation);
      if (approval) approvals.push(approval);
      continue;
    }
    if (type === 'cash.move') {
      const movement = await readMovement(database, operation, shift.id);
      if (movement) movements.push(movement);
      continue;
    }
    if (type === 'refund.create') {
      const refund = await describeRefund(database, operation);
      if (refund.shiftId !== shift.id) continue;
      refunds.push(refund);
      const { at, approverName, documentNo, totalSatang } = refund;
      approvals.push({ type: 'refund', opId, at, approverName, documentNo, totalSatang });
      continue;
    }
    const { data: order, error } = orderCreateSchema.safeParse(payload);
    if (!order) throw new LocalError('invalid_data', { cause: error });
    if (order.shiftId !== shift.id) continue;
    orders.push(order);
    if (order.discountApprovedBy === null) continue;
    approvals.push({
      type: 'discount',
      opId,
      at: order.soldAt,
      approverName: await nameOf(database, order.discountApprovedBy),
      documentNo: document ? formatDocumentNo(document.prefix, document.docNo) : null,
      discountSatang: discountTotals(order).discountSatang,
    });
  }
  const sales = sumShiftSales(orders);
  const { openingFloatSatang } = shift;
  const cash = sumCashMovements(movements);
  const cashSalesSatang = sales.receivedSatang.cash;
  const cashRefundsSatang = sumCashRefunds(refunds);
  const drawer = { openingFloatSatang, cashSalesSatang, cashRefundsSatang };
  return {
    ...{ openingFloatSatang, sales, cash, movements, refunds, cashRefundsSatang, approvals },
    expectedSatang: expectedCash({ ...drawer, ...cash }),
  };
}

/** เรียกใน transaction ที่ตรวจ `requireSaleTab` แล้ว บิลที่ยังไม่จบจะข้ามไปอยู่กะของคนถัดไปไม่ได้ */
async function requireReadyShift(database: DeviceDatabase, shiftId: string): Promise<OpenShift> {
  const shift = await database.readState('shift');
  if (shift?.id !== shiftId) throw new LocalError('no_shift');
  const isBusy =
    (await database.readState('heldBills'))?.length ||
    (await database.readState('cart'))?.length ||
    (await readPaymentRows(database)).length ||
    !(await canLeaveTables(database));
  if (isBusy) throw new LocalError('bills_left');
  return shift;
}

async function readCount(database: DeviceDatabase, shiftId: string) {
  const count = await database.readState('shiftCount');
  return count?.shiftId === shiftId ? count : undefined;
}

/**
 * ยืนยันยอดที่นับ แล้วจึงได้ยอดที่ควรมี บันทึกผลครั้งแรกก่อนคืนค่าเสมอ
 * การนับใหม่หลังเห็นยอดจึงมีร่องรอยแม้ปิดแอปคั่น สั่งซ้ำด้วย `id` เดิมไม่นับเพิ่ม
 */
export function confirmCount(
  database: DeviceDatabase,
  { id, shiftId, countedSatang }: { id: string; shiftId: string; countedSatang: number },
): Promise<CountResult> {
  const { staff, products, registers } = database;
  return withLocalErrors(() =>
    database.transaction(
      'rw',
      [...ticketTables(database), staff, products, registers],
      async () => {
        await database.requireSaleTab();
        const report = await buildReport(database, await requireReadyShift(database, shiftId));
        const before = await readCount(database, shiftId);
        if (before?.lastId === id) return { report, count: before };
        const count: ShiftCount = {
          firstCountedSatang: countedSatang,
          firstExpectedSatang: report.expectedSatang,
          ...before,
          shiftId,
          countTimes: (before?.countTimes ?? 0) + 1,
          lastId: id,
        };
        await database.writeState('shiftCount', count);
        return { report, count };
      },
    ),
  );
}

/** `null` คืองานเปิดกะถูกล้างจากเครื่องแล้ว จึงแสดงสรุปไม่ได้ */
async function describeShift(
  database: DeviceDatabase,
  { entityId, payload, seq }: Operation,
): Promise<ClosedShift | null> {
  const closing = shiftCloseSchema.safeParse(payload).data;
  if (!closing) throw new LocalError('invalid_data');
  const openedSeq = await openShiftSeq(database, entityId);
  const opened = shiftOpenSchema.safeParse(
    (await database.operations.get(openedSeq))?.payload,
  ).data;
  if (!opened) return null;
  const { openedAt, openedBy, openingFloatSatang } = opened;
  return {
    opened: { openedAt, byName: await nameOf(database, openedBy) },
    closing: { ...closing, byName: await nameOf(database, closing.closedBy) },
    report: await buildReport(database, { id: entityId, openingFloatSatang }, seq),
  };
}

function readShiftOperation(
  database: DeviceDatabase,
  find: () => PromiseLike<Operation | undefined>,
): Promise<ClosedShift | null> {
  const { state, operations, staff, products } = database;
  return withLocalErrors(() =>
    database.transaction('r', [state, operations, staff, products], async () => {
      await database.requireDevice();
      const operation = await find();
      return operation ? describeShift(database, operation) : null;
    }),
  );
}

/** `null` คือการปิดกะของรหัสงานนี้ไม่ได้ถูกบันทึก */
export const readClosedShift = (database: DeviceDatabase, opId: string) =>
  readShiftOperation(database, () => database.operations.get({ opId }));

/** กะล่าสุดที่ปิดในเครื่องนี้ `null` คือไม่มี หรือล้างไปแล้ว */
export const readLatestClosedShift = (database: DeviceDatabase) =>
  readShiftOperation(database, () => lastShiftClose(database));

/**
 * ปิดกะในการบันทึกเดียว: งาน `shift.close` และล้างกะที่เปิดอยู่ ได้ครบหรือไม่ได้เลย
 * บอกว่าปิดแล้วได้หลังฟังก์ชันนี้สำเร็จเท่านั้น สั่งซ้ำด้วยคำขอเดิมได้การปิดครั้งเดียว
 */
export function closeShift(database: DeviceDatabase, closing: ShiftClosing): Promise<void> {
  const { opId, shiftId, expectedSatang } = closing;
  const { state, operations, staff, products, registers } = database;
  return withLocalErrors(() =>
    database.transaction(
      'rw',
      [...ticketTables(database), staff, products, registers],
      async () => {
        await database.requireSaleTab();
        if (await operations.get({ opId })) return;
        const shift = await requireReadyShift(database, shiftId);
        const count = await readCount(database, shiftId);
        const report = await buildReport(database, shift);
        if (!count || report.expectedSatang !== expectedSatang) {
          throw new LocalError('amount_changed');
        }
        const operation = newShiftClose(closing, count);
        // งานที่เซิร์ฟเวอร์อ่านไม่ได้จะถูกกัก จึงต้องหยุดก่อนบันทึก
        const { success, error } = shiftCloseSchema.safeParse(operation.payload);
        if (!success) throw new LocalError('invalid_data', { cause: error });
        await addOperations(database, [operation]);
        // เปิดโต๊ะว่างค้างไว้โดยไม่ใส่อะไร กะถัดไปเริ่มที่หน้าโต๊ะ
        await state.bulkDelete(['shift', 'shiftCount', 'cartTable']);
      },
    ),
  );
}
