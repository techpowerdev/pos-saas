import { describe, expect, it } from 'vitest';
import { calculateBill } from '../receipt-tax/index.ts';
import {
  cashMoveSchema,
  type OrderCreate,
  orderCreateSchema,
  type PushedOperation,
  pushRequestSchema,
  type RefundCreate,
  refundCreateSchema,
  ticketCancelSchema,
} from './push.ts';

const id = (n: number) => `01900000-0000-7000-8000-${n.toString().padStart(12, '0')}`;
const at = '2026-12-24T10:00:00+07:00';

const operation: PushedOperation = {
  opId: id(1),
  seq: 1,
  type: 'order.create',
  entityId: id(2),
  occurredAt: at,
  payload: {},
};
const request = (operations: object[]) => ({
  deviceId: id(9),
  pendingCount: operations.length,
  operations,
});

const { lines, ...totals } = calculateBill({
  vatRateBp: 700,
  lines: [{ unitPriceSatang: 5000, modifiersSatang: 1000, qtyMilli: 1000, taxCategory: 'vat' }],
});
const order: OrderCreate = {
  ...totals,
  shiftId: id(3),
  staffId: id(4),
  channel: 'counter',
  queueNo: null,
  soldAt: at,
  businessDate: '2026-12-24',
  note: null,
  discountApprovedBy: null,
  lines: lines.map((line) => ({
    ...line,
    productId: id(5),
    name: 'สินค้าสมมติ',
    sellBy: 'piece',
    unitName: 'ชิ้น',
    modifiers: [{ name: 'ไข่มุก', priceSatang: 1000 }],
    trackStock: true,
  })),
  payments: [
    {
      method: 'cash',
      amountSatang: 6000,
      tenderedSatang: 10_000,
      confirmedBy: 'staff',
      externalRef: null,
      paidAt: at,
    },
  ],
  document: {
    id: id(6),
    seriesId: id(7),
    docNo: 1,
    docType: 'tax_abbreviated',
    taxProfileId: id(8),
    rdMachineCode: 'TEST-0000',
    issuedAt: at,
  },
};
const payment = order.payments[0];

describe('คำขอส่งงาน', () => {
  it('เนื้อหาที่ผิดไม่ทำให้ทั้งชุดถูกปฏิเสธ', () => {
    const { payload: _, ...withoutPayload } = operation;
    const parsed = pushRequestSchema.parse(
      request([{ ...operation, payload: 'ไม่ใช่บิล' }, withoutPayload]),
    );
    expect(parsed.operations.map((item) => item.payload)).toEqual(['ไม่ใช่บิล', null]);
  });

  it('รับงานจากเครื่องที่นาฬิกาย้อนไปปี 1970', () => {
    const early = { ...operation, occurredAt: '1970-01-01T00:00:00Z' };
    expect(pushRequestSchema.safeParse(request([early])).success).toBe(true);
  });

  it.each([
    ['ไม่มีลำดับ', [{ ...operation, seq: undefined }]],
    ['ลำดับเป็น 0', [{ ...operation, seq: 0 }]],
    ['ชนิดงานมีอักขระแปลก', [{ ...operation, type: 'order\u0000' }]],
    ['ปีที่ฐานข้อมูลเก็บไม่ได้', [{ ...operation, occurredAt: '0000-01-01T00:00:00Z' }]],
    ['ปีที่แปลงเขตเวลาแล้วเก็บไม่ได้', [{ ...operation, occurredAt: '9999-12-31T23:59:59-10:00' }]],
    ['เกิน 50 งาน', Array.from({ length: 51 }, () => operation)],
  ])('ไม่รับเมื่อ%s', (_name, operations) => {
    expect(pushRequestSchema.safeParse(request(operations)).success).toBe(false);
  });
});

describe('เนื้อหาบิล', () => {
  it('รับบิลที่ถูกต้องโดยไม่เปลี่ยนค่า', () => {
    expect(orderCreateSchema.parse(order)).toEqual(order);
  });

  it('รับชื่อร้านบนเอกสาร และรับบิลจากแอปรุ่นก่อนที่ไม่มีชื่อ', () => {
    const named = { ...order, document: { ...order.document, shopName: 'ร้านสมมติ' } };
    expect(orderCreateSchema.parse(named)).toEqual(named);
    expect(orderCreateSchema.parse(order).document.shopName).toBeUndefined();
  });

  it('รับบิลของโต๊ะที่กินที่ร้านและไม่มีเลขคิว', () => {
    const atTable = {
      ...order,
      channel: 'dine_in',
      queueNo: null,
      table: { id: id(8), name: 'โต๊ะ 5' },
    };
    expect(orderCreateSchema.parse(atTable)).toEqual(atTable);
    const ticketItems = [{ itemId: id(9), qtyMilli: 1000 }];
    expect(orderCreateSchema.parse({ ...atTable, ticketItems }).ticketItems).toEqual(ticketItems);
    const timed = [{ ...ticketItems[0], productId: id(10), orderedAt: order.soldAt }];
    expect(orderCreateSchema.parse({ ...atTable, ticketItems: timed }).ticketItems).toEqual(timed);
    expect(orderCreateSchema.safeParse({ ...order, ticketItems }).success).toBe(false);
    for (const wrong of [
      { channel: 'counter' },
      { queueNo: '12' },
      { table: null },
      { table: { id: id(8) } },
      { table: { id: id(8), name: '' } },
      { table: { id: id(8), name: 'โต๊ะ 5', zone: 'สวน' } },
      { ticketItems: [] },
      { ticketItems: [{ itemId: id(9), qtyMilli: 0 }] },
      { ticketItems: Array(2).fill({ itemId: id(9), qtyMilli: 1000 }) },
    ]) {
      const result = orderCreateSchema.safeParse({ ...atTable, ...wrong });
      expect(result.success, JSON.stringify(wrong)).toBe(false);
    }
  });

  it('รับบิลของโต๊ะที่คนขายไม่คิดค่าบริการ แต่ต้องไม่มีค่าบริการในบิลนั้น', () => {
    const waived = {
      ...order,
      channel: 'dine_in',
      queueNo: null,
      table: { id: id(8), name: 'โต๊ะ 5' },
      waivedServiceChargeBp: 1000,
    };
    expect(orderCreateSchema.parse(waived)).toEqual(waived);
    const { table: _table, ...counter } = waived;
    for (const wrong of [
      counter,
      { ...waived, serviceChargeBp: 1000 },
      { ...waived, waivedServiceChargeBp: 0 },
    ]) {
      expect(orderCreateSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it.each<[string, object]>([
    ['ชื่อร้านบนเอกสารว่าง', { document: { ...order.document, shopName: '' } }],
    ['มีช่องที่ไม่รู้จัก', { shopId: id(9) }],
    ['ราคามีทศนิยม', { totalSatang: 6000.5 }],
    ['ไม่มีรายการ', { lines: [] }],
    ['เงินสดยื่นมาไม่พอ', { payments: [{ ...payment, tenderedSatang: 5999 }] }],
    ['เงินโอนมีเงินทอน', { payments: [{ ...payment, method: 'transfer' }] }],
    ['ใบอย่างย่อไม่มีรหัสเครื่อง', { document: { ...order.document, rdMachineCode: null } }],
  ])('ไม่รับเมื่อ%s', (_name, overrides) => {
    expect(orderCreateSchema.safeParse({ ...order, ...overrides }).success).toBe(false);
  });
});

describe('เงินเข้า-ออก', () => {
  const move = {
    shiftId: id(1),
    staffId: id(2),
    kind: 'pay_out',
    amountSatang: 8550,
    reason: 'other',
    note: 'ค่าส่งของ',
    afterCount: false,
  };
  it('รับรายการที่ถูกต้องทั้งสองทาง', () => {
    expect(cashMoveSchema.parse(move)).toEqual(move);
    const fix = { ...move, reason: 'correction', note: null };
    expect(cashMoveSchema.parse(fix)).toEqual(fix);
    expect(cashMoveSchema.parse({ ...fix, kind: 'pay_in' }).kind).toBe('pay_in');
  });
  it.each<[string, object]>([
    ['จำนวนเป็น 0', { amountSatang: 0 }],
    ['จำนวนติดลบ', { amountSatang: -100 }],
    ['เกินเพดาน', { amountSatang: 100_000_001 }],
    ['เหตุผลเป็นของอีกทาง', { kind: 'pay_in', reason: 'purchase', note: null }],
    ['เหตุผลอื่นไม่มีข้อความ', { note: null }],
    ['เหตุผลอื่นมีแต่ช่องว่าง', { note: '  ' }],
    ['มีข้อความทั้งที่เลือกเหตุผลแล้ว', { reason: 'wages' }],
    ['เปิดลิ้นชักโดยไม่ขาย', { kind: 'no_sale' }],
    ['มีช่องที่ไม่รู้จัก', { shopId: id(9) }],
  ])('ไม่รับเมื่อ%s', (_name, overrides) => {
    expect(cashMoveSchema.safeParse({ ...move, ...overrides }).success).toBe(false);
  });
});

it('ยกเลิกทั้งโต๊ะได้หลายรายการ แต่ถ้าไม่ใช่ทั้งโต๊ะได้ทีละรายการ', () => {
  const [first, second] = [1, 2].map((n) => ({
    id: id(n),
    itemId: id(n + 10),
    name: 'ลาเต้',
    unitName: 'แก้ว',
    qtyMilli: 1000,
  }));
  const isValid = (isWholeTicket: boolean, items: unknown[]) =>
    ticketCancelSchema.safeParse({
      tableName: 'โต๊ะ 5',
      cancelledBy: id(3),
      reason: 'out_of_stock',
      totalSatang: 6000,
      isWholeTicket,
      items,
    }).success;
  expect(isValid(true, [first, second])).toBe(true);
  expect(isValid(false, [first])).toBe(true);
  expect(isValid(false, [first, second])).toBe(false);
  expect(isValid(true, [first, first])).toBe(false);
  expect(isValid(true, [])).toBe(false);
});

describe('ใบคืนเงิน', () => {
  const line = {
    lineNo: 1,
    qtyMilli: 1000,
    netSatang: 6000,
    restock: true,
    refundedQtyMilli: 0,
    refundedSatang: 0,
  };
  const refund: RefundCreate = {
    orderId: id(2),
    shiftId: id(3),
    kind: 'void',
    reason: 'wrong_item',
    method: 'cash',
    staffId: id(4),
    approvedBy: id(6),
    refundedAt: at,
    businessDate: '2026-12-24',
    totalSatang: 6000,
    lines: [line],
    document: { id: id(7), seriesId: id(8), docNo: 1, taxProfileId: id(9), issuedAt: at },
  };
  it.each<[string, object, boolean]>([
    ['ครบ', {}, true],
    ['มีชื่อร้านบนใบ', { document: { ...refund.document, shopName: 'ร้านสมมติ' } }, true],
    ['ไม่ได้เลือกรายการ', { lines: [] }, false],
    ['รายการซ้ำ', { lines: [line, line] }, false],
    ['เงินที่คืนไปแล้วไม่มีจำนวน', { lines: [{ ...line, refundedSatang: 1 }] }, false],
    ['ไม่มีผู้อนุมัติ', { approvedBy: null }, false],
    ['เหตุผลนอกรายการ', { reason: 'อื่น ๆ' }, false],
    ['คืนด้วยพร้อมเพย์', { method: 'promptpay' }, false],
    ['ส่ง VAT มาเอง', { vatSatang: 1 }, false],
  ])('%s', (_name, change, isValid) => {
    expect(refundCreateSchema.safeParse({ ...refund, ...change }).success).toBe(isValid);
  });
});
