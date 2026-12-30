import { z } from 'zod';
import { TICKET_CANCEL_REASONS, ticketLineSchema } from '../restaurant/index.ts';

/** จำนวนงานสูงสุดในคำขอเดียว */
export const MAX_PUSH_OPERATIONS = 50;

export const MAX_BILL_LINES = 500;
const MAX_BILL_PAYMENTS = 50;
/** หลายรอบรวมเป็นแถวเดียวในบิลได้ แถวของโต๊ะจึงมากกว่าแถวในบิล */
const MAX_TICKET_ROWS = 5000;

const isUnique = (values: readonly string[]) =>
  new Set(values.map((value) => value.toLowerCase())).size === values.length;

const id = z.uuid();
const satang = z.int().nonnegative();
const name = z.string().min(1).max(200);
const note = z.string().max(1000).nullable();
const MIN_TIME_MS = Date.UTC(1900, 0);
const MAX_TIME_MS = Date.UTC(9999, 0);
/** นาฬิกาเครื่องที่เพี้ยนไปหลายปียังต้องส่งงานได้ จึงกันเฉพาะปีที่ฐานข้อมูลเก็บไม่ได้ */
const time = z.iso.datetime({ offset: true }).refine((value) => {
  const at = Date.parse(value);
  return at >= MIN_TIME_MS && at < MAX_TIME_MS;
}, 'เวลาอยู่นอกช่วงที่เก็บได้');

const operation = z.object({
  opId: id,
  /** ลำดับงานของเครื่อง เริ่มที่ 1 */
  seq: z.int().positive(),
  type: z.string().regex(/^[a-z][a-z0-9_.]{0,99}$/),
  /** รหัสของสิ่งที่งานนี้สร้าง เช่น รหัสบิล */
  entityId: id,
  occurredAt: time,
  /** ตรวจแยกทีละงาน งานที่เนื้อหาผิดจึงไม่ทำให้งานอื่นในชุดส่งไม่ได้ */
  payload: z
    .unknown()
    .optional()
    .transform((value) => value ?? null),
});

export const pushRequestSchema = z.object({
  /** เครื่องเจ้าของคิว ใช้เทียบกับตัวตนที่ล็อกอินเท่านั้น ไม่ใช้แทนตัวตน */
  deviceId: id,
  /** จำนวนงานที่ยังไม่ได้ส่งทั้งหมดในเครื่อง รวมงานในคำขอนี้ */
  pendingCount: z.int().nonnegative().max(2_147_483_647),
  operations: z.array(operation).max(MAX_PUSH_OPERATIONS),
  /** งานล่าสุดที่เซิร์ฟเวอร์เคยตอบว่าได้รับแล้ว ใช้ดูว่าเซิร์ฟเวอร์ทำงานหายหรือไม่ แอปรุ่นก่อน A11 ไม่ส่ง (ADR A11-01) */
  lastSavedOpId: id.optional(),
});
export type PushRequest = z.infer<typeof pushRequestSchema>;
export type PushedOperation = PushRequest['operations'][number];

export const syncErrorCodeSchema = z.enum([
  'invalid_payload',
  'unknown_type',
  'amount_mismatch',
  'vat_rate_mismatch',
  'missing_reference',
  'already_exists',
  'wrong_time',
  'wrong_document_no',
  'approval_required',
  'ticket_already_paid',
  'refund_not_supported',
  'refund_exceeds_order',
  'device_revoked',
  'operation_conflict',
  'internal_error',
]);
export type SyncErrorCode = z.infer<typeof syncErrorCodeSchema>;

/** ลำดับของเครื่องที่เซิร์ฟเวอร์ไม่มี รวมทั้งสองปลาย `to` เป็น `null` คือทุกงานหลังจากนั้น */
const missingRange = z.object({
  from: z.int().positive(),
  to: z.int().positive().nullable(),
});
export type MissingRange = z.infer<typeof missingRange>;

export const pushResponseSchema = z.object({
  /** งานที่ไม่มีผลในนี้ยังไม่ได้บันทึก เครื่องต้องส่งใหม่ */
  results: z.array(
    z.object({
      opId: id,
      status: z.enum(['applied', 'duplicate', 'quarantined']),
      /** มีค่าเฉพาะ `quarantined` */
      errorCode: syncErrorCodeSchema.nullable(),
    }),
  ),
  serverTime: z.iso.datetime({ offset: true }),
  /** เลขล่าสุดของข้อมูลร้าน ถ้ามากกว่าที่เครื่องมีให้ดึงต่อ */
  lastRev: z.int().nonnegative(),
  /** งานของเครื่องนี้ที่ถูกกักและเจ้าของยังไม่ได้จัดการ เซิร์ฟเวอร์รุ่นเก่าไม่ส่ง */
  quarantined: z.int().nonnegative().optional(),
  /**
   * มีเมื่อเซิร์ฟเวอร์ไม่มีงานใน `lastSavedOpId` แล้ว เช่น หลังกู้ฐานข้อมูลย้อน งานในคำขอนั้นยังไม่ถูกรับ
   * เครื่องต้องส่งงานในช่วงเหล่านี้ใหม่ก่อน
   */
  missing: z.array(missingRange).min(1).optional(),
});
export type PushResponse = z.infer<typeof pushResponseSchema>;

/**
 * คำตอบตามที่แอปอ่าน แอปรุ่นเก่าต้องส่งบิลต่อได้แม้เซิร์ฟเวอร์รุ่นใหม่ตอบรหัสที่ไม่รู้จัก
 * จึงอ่านผลทีละงานด้วย `pushResultSchema` ไม่ทิ้งทั้งชุดเพราะงานเดียว
 */
export const pushReplySchema = z.object({
  results: z.array(z.unknown()),
  serverTime: pushResponseSchema.shape.serverTime,
  lastRev: pushResponseSchema.shape.lastRev,
  quarantined: pushResponseSchema.shape.quarantined,
  missing: pushResponseSchema.shape.missing,
});
export const pushResultSchema = z.object({
  opId: id,
  status: z.enum(['applied', 'duplicate', 'quarantined']),
  errorCode: z.string().nullish().default(null),
});
export type PushResult = z.infer<typeof pushResultSchema>;

// เนื้อหางานใช้ strictObject ช่องที่ไม่รู้จักจึงทำให้งานถูกกัก ไม่หายไปเงียบ ๆ

/** เนื้อหาของงาน `shift.open` รหัสกะอยู่ใน `entityId` */
export const shiftOpenSchema = z.strictObject({
  openedBy: id,
  openedAt: time,
  openingFloatSatang: satang,
});
export type ShiftOpen = z.infer<typeof shiftOpenSchema>;

/** สาเหตุที่คนขายเลือกเมื่อเงินไม่ตรง */
export const SHIFT_DIFFERENCE_REASONS = [
  'wrong_change',
  'unrecorded_payout',
  'miscount',
  'unknown',
] as const;
export type ShiftDifferenceReason = (typeof SHIFT_DIFFERENCE_REASONS)[number];

/** เนื้อหาของงาน `shift.close` รหัสกะอยู่ใน `entityId` */
export const shiftCloseSchema = z.strictObject({
  closedBy: id,
  closedAt: time,
  countedSatang: satang,
  /** ยอดที่ควรมีตามที่เครื่องคิด (ADR D2-01) */
  expectedSatang: z.int(),
  reason: z.enum(SHIFT_DIFFERENCE_REASONS).nullable(),
  /** จำนวนครั้งที่ยืนยันยอดนับ คนขายเห็นยอดที่ควรมีหลังครั้งแรก */
  countTimes: z.int().positive().max(2_147_483_647),
  firstCountedSatang: satang,
  firstExpectedSatang: z.int(),
});
export type ShiftClose = z.infer<typeof shiftCloseSchema>;

/** เหตุผลที่เลือกได้ของแต่ละทาง รายการแก้หรือลบไม่ได้ จึงแก้ด้วย `correction` ในทางตรงข้าม */
export const CASH_REASONS = {
  pay_out: ['purchase', 'wages', 'owner_draw', 'correction', 'other'],
  pay_in: ['add_change', 'return_draw', 'correction', 'other'],
} as const;
export type CashMoveKind = keyof typeof CASH_REASONS;
export type CashReason = (typeof CASH_REASONS)[CashMoveKind][number];

/** 1,000,000 บาท กันการพิมพ์เลขเกินมา */
export const MAX_CASH_MOVE_SATANG = 100_000_000;

/** ข้อความของเหตุผล `other` */
export const cashNoteSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  // ฐานข้อมูลเก็บอักขระสองแบบนี้ไม่ได้
  .refine((text) => !text.includes('\0') && !/\p{Surrogate}/u.test(text), 'มีอักขระที่ใช้ไม่ได้');

/** เนื้อหาของงาน `cash.move` รหัสรายการอยู่ใน `entityId` และเวลาอยู่ใน `occurredAt` */
export const cashMoveSchema = z
  .strictObject({
    shiftId: id,
    staffId: id,
    kind: z.enum(['pay_in', 'pay_out']),
    /** มากกว่า 0 เสมอ ทิศทางดูจาก `kind` */
    amountSatang: z.int().positive().max(MAX_CASH_MOVE_SATANG),
    reason: z.enum([...CASH_REASONS.pay_out, ...CASH_REASONS.pay_in]),
    note: cashNoteSchema.nullable(),
    /** บันทึกหลังคนขายเห็นยอดที่ควรมีของกะนี้แล้ว */
    afterCount: z.boolean(),
  })
  .refine(
    ({ kind, reason }) => (CASH_REASONS[kind] as readonly CashReason[]).includes(reason),
    'เหตุผลไม่ตรงกับทางของเงิน',
  )
  .refine(({ reason, note }) => (reason === 'other') === (note !== null), 'ข้อความไม่ตรงกับเหตุผล');
export type CashMove = z.infer<typeof cashMoveSchema>;

const orderLine = z.strictObject({
  productId: id,
  name,
  sellBy: z.enum(['piece', 'weight']),
  unitName: name,
  /** ตัวเลือกที่ลูกค้าเลือก ราคารวมกันต้องเท่ากับ `modifiersSatang` */
  modifiers: z.array(z.strictObject({ name, priceSatang: satang })).max(100),
  trackStock: z.boolean(),
  unitPriceSatang: satang,
  modifiersSatang: satang,
  qtyMilli: z.int().positive(),
  taxCategory: z.enum(['vat', 'exempt']),
  grossSatang: satang,
  lineDiscountSatang: satang,
  billDiscountSatang: satang,
  serviceChargeSatang: satang,
  netSatang: satang,
});

const payment = z
  .strictObject({
    method: z.enum(['cash', 'promptpay', 'transfer', 'card']),
    amountSatang: z.int().positive(),
    /** เงินที่ลูกค้ายื่น มีค่าเฉพาะเงินสด */
    tenderedSatang: satang.nullable(),
    confirmedBy: z.enum(['staff', 'bank']),
    externalRef: z.string().max(200).nullable(),
    paidAt: time,
  })
  .refine(
    ({ method, amountSatang, tenderedSatang }) =>
      method === 'cash'
        ? tenderedSatang !== null && tenderedSatang >= amountSatang
        : tenderedSatang === null,
    'เงินที่ยื่นไม่ตรงกับวิธีรับเงิน',
  );

/** ชื่อร้านที่อยู่บนใบ แอปรุ่นก่อน C7 ไม่ส่ง (ADR C7-01) */
const documentShopName = name.optional();

/** ใบเสร็จหรือใบอย่างย่อที่ออกพร้อมบิล */
const document = z
  .strictObject({
    id,
    seriesId: id,
    docNo: z.int().positive(),
    docType: z.enum(['receipt', 'tax_abbreviated']),
    taxProfileId: id,
    shopName: documentShopName,
    rdMachineCode: z.string().min(1).max(200).nullable(),
    issuedAt: time,
  })
  .refine(
    ({ docType, rdMachineCode }) => docType !== 'tax_abbreviated' || rdMachineCode !== null,
    'ใบอย่างย่อต้องมีรหัสเครื่องที่สรรพากรอนุมัติ',
  );

/** ชื่อโต๊ะ ณ เวลาขาย */
const orderTable = z.strictObject({ id, name });

/** เนื้อหาของงาน `order.create` รหัสบิลอยู่ใน `entityId` ยอดทุกช่องตรงกับ `Bill` */
export const orderCreateSchema = z
  .strictObject({
    shiftId: id,
    staffId: id,
    channel: z.enum(['counter', 'dine_in', 'takeaway', 'delivery']),
    queueNo: z.string().min(1).max(50).nullable(),
    soldAt: time,
    businessDate: z.iso.date(),
    note,
    discountApprovedBy: id.nullable(),
    calcVersion: z.int().positive(),
    /** null คือขายขณะร้านยังไม่จด VAT */
    vatRateBp: z.int().min(0).max(3000).nullable(),
    serviceChargeBp: z.int().min(0).max(3000),
    /** อัตราที่คนขายกดไม่คิดในบิลนี้ แอปรุ่นก่อน R5 ไม่ส่ง (ADR R5-01) */
    waivedServiceChargeBp: z.int().min(1).max(3000).exactOptional(),
    itemsSatang: satang,
    billDiscountSatang: satang,
    serviceChargeSatang: satang,
    totalSatang: satang,
    vatableGrossSatang: satang,
    exemptSatang: satang,
    vatSatang: satang,
    lines: z.array(orderLine).min(1).max(MAX_BILL_LINES),
    /** บิลที่ยอดเป็น 0 ไม่มีการรับเงิน */
    payments: z.array(payment).max(MAX_BILL_PAYMENTS),
    document,
    /** มีเฉพาะบิลของโต๊ะ แอปรุ่นก่อน R1 ไม่ส่ง */
    table: orderTable.exactOptional(),
    /** รายการของโต๊ะที่บิลนี้คิดเงิน แอปรุ่นก่อน R3 ไม่ส่ง (ADR R3-01) */
    ticketItems: z
      .array(
        z
          .strictObject({
            itemId: id,
            qtyMilli: z.int().positive(),
            /** จำนวนที่สั่งไว้ ใช้เมื่องานสั่งยังมาไม่ถึง แอปรุ่นก่อน R4 ไม่ส่ง (ADR R4-02) */
            orderedMilli: z.int().positive().exactOptional(),
            /** สินค้าและเวลาที่สั่ง ใช้ตัดสต๊อกเมื่องานสั่งยังมาไม่ถึง แอปรุ่นก่อน D7 ไม่ส่ง (ADR D7-01) */
            productId: id.exactOptional(),
            orderedAt: time.exactOptional(),
          })
          .refine(
            ({ qtyMilli, orderedMilli = qtyMilli }) => qtyMilli <= orderedMilli,
            'คิดเงินเกินจำนวนที่สั่ง',
          ),
      )
      .min(1)
      .max(MAX_TICKET_ROWS)
      .refine((items) => isUnique(items.map(({ itemId }) => itemId)), 'มีรายการซ้ำ')
      .exactOptional(),
  })
  .refine(
    ({ table, channel, queueNo }) => !table || (channel === 'dine_in' && queueNo === null),
    'บิลของโต๊ะต้องกินที่ร้านและไม่มีเลขคิว',
  )
  .refine(({ table, ticketItems }) => table || !ticketItems, 'รายการของโต๊ะต้องมีโต๊ะ')
  .refine(
    ({ table, serviceChargeBp, waivedServiceChargeBp }) =>
      waivedServiceChargeBp === undefined || (table && serviceChargeBp === 0),
    'บิลที่ไม่คิดค่าบริการต้องเป็นบิลของโต๊ะและไม่มีค่าบริการ',
  );
export type OrderCreate = z.infer<typeof orderCreateSchema>;

/** เนื้อหาของงาน `ticket.order` คือหนึ่งรอบที่สั่ง รหัสบิลเปิดค้างอยู่ใน `entityId` และรหัสรอบคือรหัสงาน */
export const ticketOrderSchema = z.strictObject({
  table: orderTable,
  /** ใช้เมื่อเซิร์ฟเวอร์ยังไม่มีบิลเปิดค้างนี้ */
  openedBy: id,
  openedAt: time,
  orderedBy: id,
  /** เรียงตามลำดับในรอบ */
  items: z
    .array(z.strictObject({ id, qtyMilli: z.int().positive(), line: ticketLineSchema }))
    .min(1)
    .max(MAX_BILL_LINES),
});
export type TicketOrder = z.infer<typeof ticketOrderSchema>;

/** เนื้อหาของงาน `ticket.cancel` เซิร์ฟเวอร์เขียนประวัติจากงานนี้ จึงไม่ต้องส่ง `audit.append` */
export const ticketCancelSchema = z
  .strictObject({
    tableName: name,
    cancelledBy: id,
    reason: z.enum(TICKET_CANCEL_REASONS),
    /** ยอดที่ไม่ได้เก็บเงิน */
    totalSatang: satang,
    isWholeTicket: z.boolean(),
    items: z
      .array(z.strictObject({ id, itemId: id, name, unitName: name, qtyMilli: z.int().positive() }))
      .min(1)
      .max(MAX_TICKET_ROWS)
      .refine((items) => isUnique(items.map(({ itemId }) => itemId)), 'มีรายการซ้ำ'),
  })
  .refine(({ isWholeTicket, items }) => isWholeTicket || items.length === 1, 'ยกเลิกได้ทีละรายการ');
export type TicketCancelOperation = z.infer<typeof ticketCancelSchema>;

/**
 * เนื้อหาของงาน `ticket.move` ใช้ทั้งย้ายไปโต๊ะว่างและรวมกับโต๊ะที่มีลูกค้า (ADR R4-01)
 * บิลที่ย้ายอยู่ใน `entityId`
 */
export const ticketMoveSchema = z
  .strictObject({
    /** โต๊ะที่บิลอยู่ตามที่คนย้ายเห็น ถ้าไม่อยู่แล้วงานนี้ไม่มีผล */
    from: orderTable,
    to: orderTable,
    /** บิลที่เห็นที่ปลายทาง `null` คือเห็นว่าโต๊ะว่าง */
    into: z.strictObject({ ticketId: id, totalSatang: satang }).nullable(),
    /** ใช้เมื่อเซิร์ฟเวอร์ยังไม่มีบิลเปิดค้างนี้ */
    openedBy: id,
    openedAt: time,
    movedBy: id,
    /** ยอดที่ยังไม่จ่ายของบิลที่ย้าย ใช้ในประวัติเท่านั้น */
    totalSatang: satang,
  })
  .refine(({ from, to }) => from.id.toLowerCase() !== to.id.toLowerCase(), 'ย้ายไปโต๊ะเดิม');
export type TicketMove = z.infer<typeof ticketMoveSchema>;

export const REFUND_REASONS = ['wrong_item', 'changed_mind', 'defective', 'wrong_price'] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

/** ไม่มีพร้อมเพย์ เพราะร้านคืนด้วยการโอนเอง */
export const REFUND_METHODS = ['cash', 'transfer', 'card'] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];

/** `refunded...` คือสิ่งที่เครื่องรู้ว่าคืนไปแล้วตอนคิดเงิน เซิร์ฟเวอร์จึงตรวจสูตรได้โดยไม่รอใบอื่น (ADR D3-01) */
const refundLine = z
  .strictObject({
    lineNo: z.int().positive(),
    qtyMilli: z.int().positive(),
    netSatang: satang,
    /** ยังไม่ได้ทำหรือขายต่อได้ จึงไม่คิดต้นทุน และกลับเข้าสต๊อกถ้าสินค้าตัดสต๊อก */
    restock: z.boolean(),
    refundedQtyMilli: z.int().nonnegative(),
    refundedSatang: satang,
  })
  .refine(
    ({ refundedQtyMilli, refundedSatang }) => refundedQtyMilli > 0 || refundedSatang === 0,
    'มีเงินที่คืนไปแล้วแต่ไม่มีจำนวน',
  );

/** เนื้อหาของงาน `refund.create` รหัสใบคืนอยู่ใน `entityId` ไม่มี VAT เพราะเซิร์ฟเวอร์คิดเอง */
export const refundCreateSchema = z.strictObject({
  orderId: id,
  /** กะที่เปิดอยู่ของเครื่องที่คืน ไม่ใช่กะที่ขาย */
  shiftId: id,
  /** `void` คือใบเดียวที่คืนครบทั้งบิล */
  kind: z.enum(['void', 'refund']),
  reason: z.enum(REFUND_REASONS),
  method: z.enum(REFUND_METHODS),
  staffId: id,
  approvedBy: id,
  refundedAt: time,
  businessDate: z.iso.date(),
  /** เงินที่จ่ายคืนจริง */
  totalSatang: satang,
  lines: z
    .array(refundLine)
    .min(1)
    .max(MAX_BILL_LINES)
    .refine(
      (lines) => new Set(lines.map(({ lineNo }) => lineNo)).size === lines.length,
      'มีรายการซ้ำ',
    ),
  /** ใบคืนเงิน เลขขึ้นต้น V */
  document: z.strictObject({
    id,
    seriesId: id,
    docNo: z.int().positive(),
    taxProfileId: id,
    shopName: documentShopName,
    issuedAt: time,
  }),
});
export type RefundCreate = z.infer<typeof refundCreateSchema>;
