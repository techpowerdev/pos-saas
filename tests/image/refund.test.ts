import { randomUUID } from 'node:crypto';
import {
  type AuditPage,
  type BillInput,
  calculateRefund,
  type OrderCreate,
  type QuarantinePage,
  type RefundCreate,
  type RefundLine,
  type RefundQuantity,
  type SalesReport,
  type ServerBill,
} from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { newShiftClose } from '../../apps/web/src/sync/shift-close.ts';
import {
  createRandom,
  randomBillInput,
} from '../../packages/core/src/receipt-tax/random-bill.test-helper.ts';
import { createHelpers, startApp } from './account-client.ts';
import {
  addProduct,
  admin,
  bangkokDate,
  count,
  createTills,
  daysFromNow,
  now,
  type Send,
  sale,
  send,
  sendOne,
  seriesOf,
  shiftOpen,
  type Till,
} from './till.ts';

const running = startApp();
const helpers = createHelpers(running);
const { openTill, prepareTill } = createTills(helpers);
afterAll(running.close);

type Sale = Send & { payload: OrderCreate };
type RefundSend = Send & { payload: RefundCreate };
const refundSeries = new Map<string, string>();

/** ใบคืนที่เครื่องคิดเองจากสิ่งที่รู้ `known` คือรายการที่เครื่องรู้ว่าคืนไปแล้ว */
function refunding(
  till: Till,
  { entityId: orderId, payload: order }: Sale,
  request: RefundQuantity[],
  { known = [], ...change }: Partial<RefundCreate> & { known?: RefundLine[] } = {},
): RefundSend {
  const { kind, totalSatang, lines } = calculateRefund(order, known, request);
  const at = change.refundedAt ?? now();
  const seq = till.nextSeq();
  const knownOf = (lineNo: number, field: 'qtyMilli' | 'netSatang') =>
    known.reduce((total, line) => total + (line.lineNo === lineNo ? line[field] : 0), 0);
  return {
    opId: randomUUID(),
    seq,
    type: 'refund.create',
    entityId: randomUUID(),
    occurredAt: at,
    payload: {
      orderId,
      shiftId: till.shiftId,
      kind,
      reason: 'changed_mind',
      method: 'cash',
      staffId: till.staffId,
      approvedBy: till.staffId,
      refundedAt: at,
      businessDate: bangkokDate(at),
      totalSatang,
      lines: lines.map((line) => ({
        ...line,
        restock: true,
        refundedQtyMilli: knownOf(line.lineNo, 'qtyMilli'),
        refundedSatang: knownOf(line.lineNo, 'netSatang'),
      })),
      document: {
        id: randomUUID(),
        seriesId: refundSeries.get(till.deviceId) ?? '',
        docNo: seq,
        taxProfileId: till.taxProfileId,
        issuedAt: at,
      },
      ...change,
    },
  };
}
const ready = async (till: Till) => {
  refundSeries.set(till.deviceId, await seriesOf(till.deviceId, 'refund_slip'));
  return till;
};
const wholeBill = ({ payload }: Sale): RefundQuantity[] =>
  payload.lines.map(({ qtyMilli }, index) => ({ lineNo: index + 1, qtyMilli }));
const one: RefundQuantity = { lineNo: 1, qtyMilli: 1000 };
const APPLIED = { status: 'applied', errorCode: null };
const kept = (errorCode: string) => ({ status: 'quarantined', errorCode });

const refundsOf = (shopId: string) =>
  admin<{ id: string; kind: string; total: number; vat: number; approved_by: string }>(
    `SELECT id, kind, total_satang::int AS total, vat_satang::int AS vat, approved_by
     FROM pos.refunds WHERE shop_id = $1 ORDER BY received_at, id`,
    [shopId],
  );
const onHand = async (till: Till) => {
  const [row] = await admin<{ qty: number }>(
    `SELECT on_hand_milli::int AS qty FROM pos.stock_balances
     WHERE shop_id = $1 AND product_id = $2`,
    [till.shopId, till.productId],
  );
  return row?.qty;
};
const quarantined = async (till: Till) =>
  (await till.owner.get('/v1/sync/quarantine')).body as QuarantinePage;
const resolve = async (till: Till, operation: Send, decision: object) =>
  (await till.owner.post(`/v1/sync/quarantine/${operation.opId}/resolve`, decision)).body;
const registerVat = (till: Till) =>
  admin(
    `UPDATE pos.shop_tax_profiles SET vat_registered = true, tax_id = '0000000000001',
       legal_name = 'ร้านสมมติ', address = 'ที่อยู่สมมติ' WHERE shop_id = $1`,
    [till.shopId],
  );
const today = async (till: Till) =>
  (await till.owner.get('/v1/reports/sales?period=today')).body as SalesReport;
const line = (unitPriceSatang: number, qtyMilli = 1000): BillInput['lines'][number] => ({
  unitPriceSatang,
  modifiersSatang: 0,
  qtyMilli,
  taxCategory: 'vat',
});
/** เครื่องที่สองของร้านเดียวกัน */
async function secondTill(shop: Awaited<ReturnType<typeof helpers.openShop>>, productId: string) {
  await shop.owner.post('/v1/registers', { name: 'จุดที่สอง' });
  const { body } = await shop.owner.get('/v1/registers');
  const registerId = body.registers.find(({ id }: { id: string }) => id !== shop.registerId).id;
  return ready(await prepareTill({ ...shop, registerId }, productId));
}

let till: Till;
beforeEach(async () => {
  till = await ready(await openTill());
});

describe('รับใบคืนเงิน', () => {
  it('ยกเลิกทั้งบิล ของกลับเข้าสต๊อก มีเอกสารและประวัติ ส่งซ้ำได้ใบเดียว บิลเดิมไม่เปลี่ยน', async () => {
    const bill = sale(till);
    const refund = refunding(till, bill, wholeBill(bill));
    const readBill = () =>
      admin('SELECT to_jsonb(o) AS bill FROM pos.orders o WHERE id = $1', [bill.entityId]);
    expect(await sendOne(till, bill)).toMatchObject(APPLIED);
    const before = await readBill();
    expect(await onHand(till)).toBe(-3255);

    expect(await sendOne(till, refund)).toMatchObject(APPLIED);
    expect(await sendOne(till, refund)).toMatchObject({ status: 'duplicate' });
    expect(await refundsOf(till.shopId)).toMatchObject([
      { id: refund.entityId, kind: 'void', total: bill.payload.totalSatang, vat: 0 },
    ]);
    expect(await onHand(till)).toBe(0);
    expect(await readBill()).toEqual(before);
    const [document] = await admin(
      `SELECT doc_type, doc_no::int AS no, order_id FROM pos.documents WHERE refund_id = $1`,
      [refund.entityId],
    );
    expect(document).toEqual({ doc_type: 'refund_slip', no: refund.seq, order_id: bill.entityId });

    const from = bangkokDate(now());
    const { body } = await till.owner.get(`/v1/audit-logs?from=${from}&topic=money`);
    const entry = (body as AuditPage).entries.find(({ action }) => action === 'order.void');
    expect(entry).toMatchObject({
      actor: { id: till.staffId },
      approver: { id: till.staffId },
      after: {
        refundNo: expect.stringMatching(/^V01A-\d{6}$/),
        receiptNo: expect.stringMatching(/^R01A-\d{6}$/),
        totalSatang: bill.payload.totalSatang,
        method: 'cash',
        reason: 'changed_mind',
      },
    });
  });

  it('ของที่ใช้ไปแล้วและสินค้าที่ไม่ตัดสต๊อกไม่กลับเข้า', async () => {
    const bill = sale(till);
    const [, untracked] = bill.payload.lines;
    if (untracked) untracked.trackStock = false;
    const refund = refunding(till, bill, [one, { lineNo: 2, qtyMilli: 1255 }]);
    const [broken] = refund.payload.lines;
    if (broken) broken.restock = false;
    await send(till, [bill, refund]);
    expect(await count('refunds', till.shopId)).toBe(1);
    expect(await onHand(till)).toBe(-2000);
    const items = await admin('SELECT restock FROM pos.refund_items WHERE refund_id = $1', [
      refund.entityId,
    ]);
    expect(items).toEqual([{ restock: false }, { restock: true }]);
  });

  it('ใบที่สองมาก่อนใบแรก รับทั้งคู่ และเงินกับ VAT รวมเท่าบิลเดิม', async () => {
    await registerVat(till);
    const bill = sale(till, {}, { vatRateBp: 700, lines: [line(3333, 3000)] });
    const first = refunding(till, bill, [one]);
    const second = refunding(till, bill, [{ lineNo: 1, qtyMilli: 2000 }], {
      known: first.payload.lines,
    });
    const { results } = await send(till, [bill, second, first]);
    expect(results).toMatchObject([APPLIED, APPLIED, APPLIED]);
    const refunds = await refundsOf(till.shopId);
    expect(refunds.map(({ kind }) => kind)).toEqual(['refund', 'refund']);
    const sum = (key: 'total' | 'vat') => refunds.reduce((total, row) => total + row[key], 0);
    expect(sum('total')).toBe(bill.payload.totalSatang);
    expect(sum('vat')).toBe(bill.payload.vatSatang);
  });

  it('บิล 0 บาทยกเลิกได้เพื่อเอาของกลับเข้าสต๊อก', async () => {
    const bill = sale(till, { payments: [] }, { lines: [line(0)] });
    const { results } = await send(till, [bill, refunding(till, bill, wholeBill(bill))]);
    expect(results).toMatchObject([APPLIED, APPLIED]);
    expect(await onHand(till)).toBe(0);
  });

  it('คืนได้แม้ค่าสมาชิกหมด', async () => {
    const bill = sale(till);
    await sendOne(till, bill);
    await admin(
      `UPDATE pos.entitlements SET paid_until = '2020-01-01', grace_days = 0 WHERE shop_id = $1`,
      [till.shopId],
    );
    expect(await sendOne(till, refunding(till, bill, [one]))).toMatchObject(APPLIED);
  });
});

it('บิลสุ่มทยอยคืนจนหมด ทั้งส่งตามลำดับและสลับลำดับ เงินและ VAT รวมเท่าบิลเดิมทุกใบ', async () => {
  await registerVat(till);
  const random = createRandom(11);
  const bills = 200;
  const queue: Send[] = [];
  for (let index = 0; index < bills; index += 1) {
    const input = { ...randomBillInput(random), vatRateBp: 700 };
    const bill = sale(till, {}, input);
    if (bill.payload.totalSatang === 0) bill.payload.payments = [];
    const left = bill.payload.lines.map(({ qtyMilli }) => qtyMilli);
    const known: RefundLine[] = [];
    const slips: Send[] = [];
    while (left.some((qty) => qty > 0)) {
      const request = left.flatMap((qty, at) => {
        const qtyMilli = random.pick([0, qty, random.int(0, qty)]);
        return qtyMilli > 0 ? [{ lineNo: at + 1, qtyMilli }] : [];
      });
      if (request.length === 0) continue;
      const slip = refunding(till, bill, request, { known: [...known] });
      for (const item of request) {
        left[item.lineNo - 1] = (left[item.lineNo - 1] ?? 0) - item.qtyMilli;
      }
      known.push(...slip.payload.lines);
      slips.push(slip);
    }
    queue.push(bill);
    const isShuffled = index % 2 === 1;
    while (slips.length > 0) {
      queue.push(...slips.splice(isShuffled ? random.int(0, slips.length - 1) : 0, 1));
    }
  }
  for (let start = 0; start < queue.length; start += 50) {
    const { results } = await send(till, queue.slice(start, start + 50));
    expect(results.filter(({ status }) => status !== 'applied')).toEqual([]);
  }
  const wrong = await admin(
    `SELECT o.id FROM pos.orders o JOIN pos.refunds r ON r.shop_id = o.shop_id AND r.order_id = o.id
     WHERE o.shop_id = $1 GROUP BY o.shop_id, o.id
     HAVING (sum(r.total_satang), sum(r.vatable_gross_satang), sum(r.exempt_satang), sum(r.vat_satang))
       IS DISTINCT FROM (o.total_satang, o.vatable_gross_satang, o.exempt_satang, o.vat_satang)`,
    [till.shopId],
  );
  expect(wrong).toEqual([]);
  expect(await count('orders', till.shopId)).toBe(bills);
  expect(await count('refunds', till.shopId)).toBe(queue.length - bills);
  expect(await onHand(till)).toBe(0);
});

describe('สองเครื่องคืนบิลเดียวกัน', () => {
  it('คืนชิ้นสุดท้ายพร้อมกัน รับใบเดียว อีกใบถูกกักและไม่หักรายงาน', async () => {
    const shop = await helpers.openShop();
    const productId = await addProduct(shop.shopId);
    const a = await ready(await prepareTill(shop, productId));
    const b = await secondTill(shop, productId);
    const bill = sale(a, {}, { lines: [line(5000)] });
    await sendOne(a, bill);
    const slips = [refunding(a, bill, [one]), refunding(b, bill, [one])] as const;
    const results = await Promise.all([sendOne(a, slips[0]), sendOne(b, slips[1])]);
    expect(results.map((result) => result?.errorCode ?? '').sort()).toEqual([
      '',
      'refund_exceeds_order',
    ]);
    const { items, billCount, totalSatang } = await quarantined(a);
    expect(items).toMatchObject([
      { type: 'refund.create', totalSatang: 5000, receiptNo: expect.stringMatching(/^V0/) },
    ]);
    // ใบคืนไม่ใช่ยอดขาย จึงไม่อยู่ในยอดของบิลที่ต้องตรวจ
    expect([billCount, totalSatang]).toEqual([0, 0]);
    expect(await today(a)).toMatchObject({
      totalSatang: 5000,
      netSatang: 0,
      refunds: { count: 1 },
    });
    const lost = results[0]?.errorCode ? slips[0] : slips[1];
    expect(
      await resolve(a, lost, { action: 'accept', errorCode: 'refund_exceeds_order' }),
    ).toMatchObject({ code: 'not_acceptable' });
    expect(
      await resolve(a, lost, { action: 'dismiss', reason: 'other', note: 'จ่ายซ้ำ' }),
    ).toMatchObject({ status: 'dismissed' });
  });

  it('คืนคนละชิ้นโดยไม่รู้กัน แล้วคืนชิ้นสุดท้าย รวมเท่าบิล', async () => {
    const shop = await helpers.openShop();
    const productId = await addProduct(shop.shopId);
    const a = await ready(await prepareTill(shop, productId));
    const b = await secondTill(shop, productId);
    const input = { lines: [line(3334, 3000)], discount: { type: 'amount', satang: 2 } } as const;
    const bill = sale(a, { discountApprovedBy: a.staffId }, input);
    await sendOne(a, bill);
    const first = refunding(a, bill, [one]);
    const second = refunding(b, bill, [one]);
    expect(await Promise.all([sendOne(a, first), sendOne(b, second)])).toMatchObject([
      APPLIED,
      APPLIED,
    ]);
    const known = [...first.payload.lines, ...second.payload.lines];
    expect(await sendOne(b, refunding(b, bill, [one], { known }))).toMatchObject(APPLIED);
    const totals = (await refundsOf(shop.shopId)).map(({ total }) => total);
    expect(totals).toEqual([3333, 3333, 3334]);
  });
});

describe('ใบคืนที่ตรวจไม่ผ่าน', () => {
  it('คืนเกิน ยอดไม่ตรงสูตร หรือบอกชนิดผิด ถูกกักโดยไม่บันทึกอะไร', async () => {
    const bill = sale(till);
    await sendOne(till, bill);
    const tooMany = refunding(till, bill, [one]);
    Object.assign(tooMany.payload.lines[0] ?? {}, { qtyMilli: 2001 });
    const wrongLine = refunding(till, bill, [one]);
    Object.assign(wrongLine.payload.lines[0] ?? {}, { netSatang: 1 });
    const wrongTotal = refunding(till, bill, [one], { totalSatang: 1 });
    const wrongKind = refunding(till, bill, [one], { kind: 'void' });
    const unknownLine = refunding(till, bill, [one]);
    Object.assign(unknownLine.payload.lines[0] ?? {}, { lineNo: 9 });
    const operations = [tooMany, wrongLine, wrongTotal, wrongKind, unknownLine];
    const { results } = await send(till, operations);
    expect(results.map(({ errorCode }) => errorCode)).toEqual([
      'refund_exceeds_order',
      ...Array(4).fill('amount_mismatch'),
    ]);
    expect(await count('refunds', till.shopId)).toBe(0);
    expect(await onHand(till)).toBe(-3255);
  });

  it('ผู้อนุมัติไม่ใช่เจ้าของ เจ้าของกดรับแล้วเป็นผู้อนุมัติแทน', async () => {
    const { body: cashier } = await till.owner.post('/v1/staff', { name: 'ฝน', pin: '7316' });
    const bill = sale(till);
    const refund = refunding(till, bill, [one], { approvedBy: cashier.id });
    const { results } = await send(till, [bill, refund]);
    expect(results).toMatchObject([APPLIED, kept('approval_required')]);
    expect(await resolve(till, refund, { action: 'retry' })).toMatchObject({
      status: 'quarantined',
      item: { errorCode: 'approval_required' },
    });
    expect(
      await resolve(till, refund, { action: 'accept', errorCode: 'approval_required' }),
    ).toMatchObject({ status: 'applied' });
    expect(await refundsOf(till.shopId)).toMatchObject([{ approved_by: till.staffId }]);
  });

  it('วันที่ผิดหรือเลขเกินลำดับงาน เจ้าของรับได้ทีละเรื่อง', async () => {
    const bill = sale(till);
    const refund = refunding(till, bill, [one], { businessDate: '2020-01-01' });
    refund.payload.document.docNo = 5000;
    const { results } = await send(till, [bill, refund]);
    expect(results[1]).toMatchObject(kept('wrong_document_no'));
    expect(
      await resolve(till, refund, { action: 'accept', errorCode: 'wrong_document_no' }),
    ).toMatchObject({ item: { errorCode: 'wrong_time', errorDetail: 'businessDate' } });
    expect(
      await resolve(till, refund, { action: 'accept', errorCode: 'wrong_time' }),
    ).toMatchObject({
      status: 'applied',
    });
  });

  it('บิลเดิมถูกกักอยู่ ใบคืนรอ แล้วผ่านตามเมื่อเจ้าของรับบิล', async () => {
    const bill = sale(till);
    bill.payload.document.docNo = 5000;
    const refund = refunding(till, bill, wholeBill(bill));
    const { results } = await send(till, [bill, refund]);
    expect(results).toMatchObject([kept('wrong_document_no'), kept('missing_reference')]);
    expect(
      await resolve(till, bill, { action: 'accept', errorCode: 'wrong_document_no' }),
    ).toMatchObject({ status: 'applied', released: 1 });
    expect(await count('refunds', till.shopId)).toBe(1);
  });

  it('เวลาที่คืนก่อนเวลาขายเกิน 1 ชั่วโมงถูกกัก เจ้าของรับได้ ต่างกันน้อยกว่านั้นรับเลย', async () => {
    const minutesAgo = (minutes: number) => daysFromNow(-minutes / 1440);
    const bill = sale(till);
    const near = refunding(till, bill, [one], { refundedAt: minutesAgo(59) });
    const early = refunding(till, bill, [{ lineNo: 2, qtyMilli: 1255 }], {
      refundedAt: minutesAgo(62),
    });
    const { results } = await send(till, [bill, near, early]);
    expect(results).toMatchObject([APPLIED, APPLIED, kept('wrong_time')]);
    expect((await quarantined(till)).items[0]).toMatchObject({ errorDetail: 'orderId' });
    expect(await resolve(till, early, { action: 'accept', errorCode: 'wrong_time' })).toMatchObject(
      { status: 'applied' },
    );
  });

  it('เจ้าของรับบิลแล้ว ใบคืนที่รออยู่แต่เวลาผิดยังถูกกักเพราะเวลา', async () => {
    const bill = sale(till);
    bill.payload.document.docNo = 5000;
    const refund = refunding(till, bill, [one], { refundedAt: daysFromNow(-0.5) });
    const { results } = await send(till, [bill, refund]);
    expect(results).toMatchObject([kept('wrong_document_no'), kept('missing_reference')]);
    expect(
      await resolve(till, bill, { action: 'accept', errorCode: 'wrong_document_no' }),
    ).toMatchObject({ status: 'applied', released: 0 });
    expect((await quarantined(till)).items).toMatchObject([
      { errorCode: 'wrong_time', errorDetail: 'orderId' },
    ]);
    expect(await count('refunds', till.shopId)).toBe(0);
  });

  it('เลขใบคืนซ้ำบอกเวลาของใบคืนที่ใช้เลขไปแล้ว', async () => {
    const bill = sale(till);
    const first = refunding(till, bill, [one]);
    const known = first.payload.lines;
    const second = refunding(till, bill, [one], { known });
    second.payload.document.docNo = first.payload.document.docNo;
    const { results } = await send(till, [bill, first, second]);
    expect(results[2]).toMatchObject(kept('already_exists'));
    const { body } = await till.owner.get(`/v1/sync/quarantine/${second.opId}`);
    expect(body.existingSoldAt).toBe(first.payload.refundedAt);
  });

  it('บิล กะ ชุดเลข หรือแถวผู้เสียภาษีของร้านอื่นหรือเครื่องอื่นใช้ไม่ได้', async () => {
    const other = await ready(await openTill());
    const [mine, theirs] = [sale(till), sale(other)];
    await sendOne(other, theirs);
    const wrongDocument = (change: object) => {
      const refund = refunding(till, mine, [one]);
      Object.assign(refund.payload.document, change);
      return refund;
    };
    const { results } = await send(till, [
      mine,
      refunding(till, theirs, [one]),
      refunding(till, mine, [one], { shiftId: other.shiftId }),
      refunding(till, mine, [one], { staffId: other.staffId }),
      // ชุดเลขใบเสร็จใช้ออกใบคืนไม่ได้
      wrongDocument({ seriesId: till.seriesId }),
      wrongDocument({ seriesId: refundSeries.get(other.deviceId) }),
      wrongDocument({ taxProfileId: other.taxProfileId }),
    ]);
    expect(results.map(({ errorCode }) => errorCode)).toEqual([
      null,
      ...Array(6).fill('missing_reference'),
    ]);
    // เจ้าของร้านอื่นอนุมัติแทนไม่ได้
    const approved = refunding(till, mine, [one], { approvedBy: other.staffId });
    expect(await sendOne(till, approved)).toMatchObject(kept('approval_required'));
    expect(await count('refunds', other.shopId)).toBe(0);
  });

  it('บิลที่ออกเป็นใบกำกับภาษียังคืนไม่ได้', async () => {
    await registerVat(till);
    const bill = sale(till, {}, { vatRateBp: 700 });
    Object.assign(bill.payload.document, {
      docType: 'tax_abbreviated',
      seriesId: await seriesOf(till.deviceId, 'tax_abbreviated'),
      rdMachineCode: 'สมมติ',
    });
    const { results } = await send(till, [bill, refunding(till, bill, wholeBill(bill))]);
    expect(results).toMatchObject([APPLIED, kept('refund_not_supported')]);
  });
});

describe('ยอดกะและรายงาน', () => {
  const close = (countedSatang: number, shift = till): Send => ({
    ...newShiftClose(
      {
        opId: randomUUID(),
        shiftId: shift.shiftId,
        closedBy: shift.staffId,
        closedAt: now(),
        countedSatang,
        expectedSatang: countedSatang,
        reason: null,
      },
      { countTimes: 1, firstCountedSatang: countedSatang, firstExpectedSatang: countedSatang },
    ),
    seq: shift.nextSeq(),
  });
  /** `undefined` คือเครื่องกับเซิร์ฟเวอร์คิดได้เท่ากัน */
  const systemExpected = async () => {
    const [row] = await admin<{ after: { system_expected_satang?: number } }>(
      `SELECT after FROM pos.audit_logs WHERE shop_id = $1 AND action = 'shift.close'`,
      [till.shopId],
    );
    expect(row).toBeDefined();
    return row?.after.system_expected_satang;
  };

  it('คืนเงินสดหักจากกะที่คืน โอนคืนไม่หัก', async () => {
    const bill = sale(till, {}, { lines: [line(6500, 2000), line(14_000)] });
    const cash = refunding(till, bill, [one]);
    const known = cash.payload.lines;
    const transfer = refunding(till, bill, [one], { known, method: 'transfer' });
    // ตั้งต้น 1,000.00 ขายเงินสด 270.00 คืนเงินสด 65.00
    await send(till, [bill, cash, transfer, close(120_500)]);
    expect(await count('shift_closings', till.shopId)).toBe(1);
    expect(await systemExpected()).toBeUndefined();
  });

  it('คืนในกะใหม่ไม่เปลี่ยนยอดของกะที่ขาย', async () => {
    const bill = sale(till, {}, { lines: [line(10_000)] });
    await send(till, [bill, close(110_000)]);
    expect(await systemExpected()).toBeUndefined();
    const next = { ...till, shiftId: randomUUID() };
    const refund = refunding(next, bill, [one]);
    const { results } = await send(till, [shiftOpen(next), refund, close(90_000, next)]);
    expect(results.map(({ status }) => status)).toEqual(['applied', 'applied', 'applied']);
    const rows = await admin(
      `SELECT 1 FROM pos.audit_logs WHERE shop_id = $1 AND after ? 'system_expected_satang'`,
      [till.shopId],
    );
    expect(rows).toEqual([]);
  });

  it('หักในวันที่คืน ไม่เปลี่ยนยอดของวันที่ขาย และแยกตามวิธี', async () => {
    await admin(`UPDATE pos.shops SET created_at = now() - interval '9 days' WHERE id = $1`, [
      till.shopId,
    ]);
    await admin(`UPDATE pos.shifts SET opened_at = now() - interval '9 days' WHERE id = $1`, [
      till.shiftId,
    ]);
    const soldAt = daysFromNow(-1);
    const old = sale(till, { soldAt }, { lines: [line(20_000)] });
    old.payload.document.issuedAt = soldAt;
    const bill = sale(till, {}, { lines: [line(50_000)] });
    // ต้นทุนเริ่มใช้หลังบิลเมื่อวาน จึงเพิ่มค่าที่เก่ากว่า
    await admin(
      `INSERT INTO pos.product_costs (shop_id, product_id, effective_from, cost_satang)
       VALUES ($1, $2, now() - interval '20 days', 3000)`,
      [till.shopId, till.productId],
    );
    await send(till, [old, bill]);
    const read = async (period: string) =>
      (await till.owner.get(`/v1/reports/sales?period=${period}`)).body as SalesReport;
    const yesterday = await read('yesterday');
    const refund = refunding(till, old, wholeBill(old));
    expect(await sendOne(till, refund)).toMatchObject(APPLIED);

    expect({ ...(await read('yesterday')), readAt: '' }).toMatchObject({
      billCount: yesterday.billCount,
      totalSatang: 20_000,
      netSatang: 20_000,
      grossProfitSatang: 17_000,
      refunds: { count: 0 },
    });
    // วันนี้ขายกำไร 500 - 20 คืนกำไร 200 - 30
    expect(await today(till)).toMatchObject({
      billCount: 1,
      totalSatang: 50_000,
      netSatang: 30_000,
      averageSatang: 50_000,
      grossProfitSatang: 48_000 - 17_000,
      refunds: {
        count: 1,
        totalSatang: 20_000,
        methods: [{ method: 'cash', amountSatang: 20_000 }],
      },
    });
    const week = await read('last_7_days');
    expect(week).toMatchObject({
      totalSatang: 70_000,
      netSatang: 50_000,
      grossProfitSatang: 48_000,
    });
    expect(week.days.map(({ refundSatang }) => refundSatang)).toEqual([0, 0, 0, 0, 0, 0, 20_000]);
  });

  it.each([
    ['ยังไม่ได้ทำ', true, true, 0],
    ['ยังไม่ได้ทำ', true, false, 0],
    ['ทำไปแล้ว', false, true, -2000],
    ['ทำไปแล้ว', false, false, -2000],
  ])(
    'ขาย 100 ต้นทุน 20 แล้วคืน: %s (restock %s, ตัดสต๊อก %s) กำไร %i สตางค์',
    async (_name, restock, trackStock, profit) => {
      await admin(
        `INSERT INTO pos.product_costs (shop_id, product_id, effective_from, cost_satang)
       VALUES ($1, $2, now() - interval '20 days', 2000)`,
        [till.shopId, till.productId],
      );
      const bill = sale(till, {}, { lines: [line(10_000)] });
      Object.assign(bill.payload.lines[0] ?? {}, { trackStock });
      const refund = refunding(till, bill, wholeBill(bill));
      Object.assign(refund.payload.lines[0] ?? {}, { restock });
      await send(till, [bill, refund]);
      expect(await today(till)).toMatchObject({ netSatang: 0, grossProfitSatang: profit });
      expect((await onHand(till)) ?? 0).toBe(trackStock && !restock ? -1000 : 0);
    },
  );

  it('วันที่ไม่มีบิลแต่คืนบิลเก่า ยอดสุทธิติดลบ และของเสียไม่ได้ต้นทุนคืน', async () => {
    const bill = sale(till, {}, { lines: [line(8000)] });
    await sendOne(till, bill);
    // ย้ายบิลไปวันก่อนหน้าโดยตรง เพราะทดสอบเฉพาะการรวมยอด
    await admin(`UPDATE pos.orders SET business_date = business_date - 1 WHERE id = $1`, [
      bill.entityId,
    ]);
    const refund = refunding(till, bill, [one], { method: 'transfer', reason: 'defective' });
    Object.assign(refund.payload.lines[0] ?? {}, { restock: false });
    expect(await sendOne(till, refund)).toMatchObject(APPLIED);
    expect(await today(till)).toMatchObject({
      billCount: 0,
      totalSatang: 0,
      netSatang: -8000,
      averageSatang: null,
      grossProfitSatang: -8000,
      refunds: { methods: [{ method: 'transfer', amountSatang: 8000 }] },
    });
  });
});

describe('ค้นบิลจากเครื่องอื่น', () => {
  const noOf = ({ payload }: Sale) => `R01A-${String(payload.document.docNo).padStart(6, '0')}`;
  const find = async (till: Till, documentNo: string) =>
    till.client.get(`/v1/orders?document_no=${encodeURIComponent(documentNo)}`);

  it('ได้บิลพอคืนเงินต่อ ใบคืนที่รับแล้ว และเวลาที่เครื่องที่ขายติดต่อ ไม่มีต้นทุน', async () => {
    const till = await ready(await openTill());
    await registerVat(till);
    const bill = sale(till, {}, { vatRateBp: 700, discount: { type: 'amount', satang: 501 } });
    expect(await sendOne(till, bill)).toMatchObject(APPLIED);
    const first = refunding(till, bill, [one], { reason: 'defective', method: 'transfer' });
    expect(await sendOne(till, first)).toMatchObject(APPLIED);

    const { status, body } = await find(till, ` ${noOf(bill).toLowerCase()} `);
    expect(status, JSON.stringify(body)).toBe(200);
    const found = body as ServerBill;
    const { soldAt, lines, payments, totalSatang, calcVersion } = bill.payload;
    expect(found).toMatchObject({
      orderId: bill.entityId,
      documentNo: noOf(bill),
      isTaxInvoice: false,
      soldBy: { deviceId: till.deviceId, lastSeenAt: expect.any(String) },
      order: {
        ...{ lines, totalSatang, calcVersion, queueNo: 'Q1' },
        payments: payments.map(({ method, amountSatang }) => ({ method, amountSatang })),
      },
      refunds: [
        {
          id: first.entityId,
          ...{ method: 'transfer', reason: 'defective' },
          totalSatang: first.payload.totalSatang,
          lines: first.payload.lines.map(({ lineNo, qtyMilli, netSatang }) => {
            return { lineNo, qtyMilli, netSatang };
          }),
        },
      ],
    });
    expect(Date.parse(found.order.soldAt)).toBe(Date.parse(soldAt));
    expect(JSON.stringify(body)).not.toMatch(/cost/i);
    // ศูนย์นำเกินเป็นบิลเดียวกัน แต่ใบคืนต้องอ้างเลขตามใบเสร็จ
    const padded = await find(till, noOf(bill).replace('-', '-0'));
    expect(padded.body).toMatchObject({ orderId: bill.entityId, documentNo: noOf(bill) });

    // เครื่องที่รู้ใบแรกจากเซิร์ฟเวอร์คืนส่วนที่เหลือได้พอดี
    const known = found.refunds.flatMap((refund) => refund.lines);
    const rest = refunding(
      till,
      { ...bill, payload: { ...bill.payload, ...found.order } as OrderCreate },
      [one, { lineNo: 2, qtyMilli: 1255 }],
      { known },
    );
    expect(await sendOne(till, rest)).toMatchObject(APPLIED);
    expect(first.payload.totalSatang + rest.payload.totalSatang).toBe(totalSatang);
  });

  it('ร้านอื่นค้นไม่เจอแม้เลขเดียวกันมีจริง บิลที่ยังไม่มาถึงและเลขไม่ครบก็ไม่เจอ', async () => {
    const mine = await ready(await openTill());
    const other = await ready(await openTill());
    const bill = sale(mine);
    await sendOne(mine, bill);
    expect(await find(other, noOf(bill))).toMatchObject({
      status: 404,
      body: { code: 'bill_not_found' },
    });
    expect(await find(mine, 'R01A-009999')).toMatchObject({ status: 404 });
    for (const documentNo of ['2', 'R01A-', "R01A-000001' OR 1=1", 'R01A-0000000000000001']) {
      expect(await find(mine, documentNo), documentNo).toMatchObject({ status: 400 });
    }
    expect(await find({ ...mine, client: mine.owner }, noOf(bill))).toMatchObject({ status: 401 });
  });

  it('อีกเครื่องของร้านคืนบิลที่ค้นเจอได้ และเงินออกจากกะของเครื่องนั้น', async () => {
    const seller = await ready(await openTill());
    const { body } = await seller.owner.post('/v1/registers', { name: 'จุดคิดเงิน 2' });
    const registerId = (body as { id: string }).id;
    const { shopId, staffId: ownerId, owner, productId } = seller;
    const other = await ready(
      await prepareTill({ phone: '', shopId, ownerId, owner, registerId }, productId),
    );
    const bill = sale(seller);
    await sendOne(seller, bill);
    const { body: found } = await find(other, noOf(bill));
    expect(found).toMatchObject({ orderId: bill.entityId, soldBy: { deviceId: seller.deviceId } });
    const refund = refunding(other, bill, wholeBill(bill));
    expect(await sendOne(other, refund)).toMatchObject(APPLIED);
    const { body: after } = await find(seller, noOf(bill));
    expect((after as ServerBill).refunds).toMatchObject([
      { id: refund.entityId, documentNo: expect.stringMatching(/^V02A-/) },
    ]);
  });
});
