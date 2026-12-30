import { randomUUID } from 'node:crypto';
import type {
  AuditPage,
  QuarantineDetail,
  QuarantinePage,
  QuarantineResult,
  ResolveQuarantine,
} from '@pos/core';
import { afterAll, describe, expect, it } from 'vitest';
import { createHelpers, startApp } from './account-client.ts';
import {
  admin,
  bangkokDate,
  count,
  createTills,
  daysFromNow,
  type Send,
  sale,
  saleCounts,
  send,
  sendOne,
  shiftOpen,
  type Till,
} from './till.ts';

const running = startApp();
const { openShop, enroll } = createHelpers(running);
const { openTill, prepareTill } = createTills({ openShop, enroll });
afterAll(running.close);

const list = async (till: Pick<Till, 'owner'>, query = '') => {
  const { status, body } = await till.owner.get(`/v1/sync/quarantine${query}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body as QuarantinePage;
};
const resolve = (till: Pick<Till, 'owner'>, id: string, decision: ResolveQuarantine) =>
  till.owner.post(`/v1/sync/quarantine/${id}/resolve`, decision);
const settle = async (till: Pick<Till, 'owner'>, id: string, decision: ResolveQuarantine) => {
  const { status, body } = await resolve(till, id, decision);
  expect(status, JSON.stringify(body)).toBe(200);
  return body as QuarantineResult;
};
const history = async (till: Till) => {
  const { body } = await till.owner.get(
    `/v1/audit-logs?from=${bangkokDate(daysFromNow(0))}&topic=money`,
  );
  return (body as AuditPage).entries.filter(({ action }) => action.startsWith('quarantine.'));
};
const revoke = (till: Till) => till.owner.post(`/v1/devices/${till.deviceId}/revoke`);

/** บิลที่นาฬิกาเครื่องเร็วไป 3 วัน */
const futureSale = (till: Till) => sale(till, { soldAt: daysFromNow(3) });
/** บิลที่อ้างกะซึ่งยังไม่มี */
const orphanSale = (till: Till, shiftId: string = randomUUID()) => sale(till, { shiftId });

describe('ดูงานที่ถูกกัก', () => {
  it('เห็นเลขใบเสร็จ ยอด คนขาย สาเหตุ และเนื้อหาเต็ม พร้อมยอดรวมที่ยังไม่นับ', async () => {
    const till = await openTill();
    const [first, second] = [futureSale(till), orphanSale(till)];
    await send(till, [first, second]);

    const page = await list(till);
    const { totalSatang } = first.payload;
    expect(page).toMatchObject({
      billCount: 2,
      otherCount: 0,
      totalSatang: totalSatang * 2,
      revokedDevices: [],
      nextCursor: null,
    });
    expect(page.items.map(({ id }) => id)).toEqual([second.opId, first.opId]);
    const [prefix] = await admin<{ prefix: string }>(
      'SELECT prefix FROM pos.doc_series WHERE id = $1',
      [till.seriesId],
    );
    expect(page.items[1]).toMatchObject({
      type: 'order.create',
      errorCode: 'wrong_time',
      staffName: 'เจ้าของสมมติ',
      deviceLabel: 'แท็บเล็ตสมมติ',
      receiptNo: `${prefix?.prefix}-${String(first.payload.document.docNo).padStart(6, '0')}`,
      totalSatang,
    });

    const { body } = await till.owner.get(`/v1/sync/quarantine/${first.opId}`);
    expect((body as QuarantineDetail).payload).toEqual(first.payload);
  });

  it('เนื้อหาที่ผิดรูปแบบไม่ทำให้เปิดรายการไม่ได้', async () => {
    const till = await openTill();
    const broken = (change: object): Send => {
      const good = sale(till);
      return { ...good, payload: { ...good.payload, ...change } };
    };
    await send(till, [
      { ...sale(till), payload: 'ข้อความ' },
      { ...sale(till), payload: null },
      { ...sale(till), payload: [1, 2] },
      { ...sale(till), type: 'order.unknown' },
      broken({ totalSatang: -1 }),
      broken({ totalSatang: 1.5 }),
      broken({ totalSatang: 1e300 }),
      broken({ totalSatang: '100' }),
      broken({ staffId: 'ก', document: { seriesId: 'ก', docNo: 1e300 } }),
      broken({ document: 'ข้อความ' }),
    ]);
    const { items, billCount, otherCount } = await list(till);
    expect([billCount, otherCount]).toEqual([9, 1]);
    for (const { id } of items) {
      expect((await till.owner.get(`/v1/sync/quarantine/${id}`)).status).toBe(200);
      expect(await settle(till, id, { action: 'retry' })).toMatchObject({ status: 'quarantined' });
    }
  });

  it('แบ่งหน้าได้ครบไม่ซ้ำ แม้รายการสุดท้ายของหน้าก่อนถูกจัดการแล้ว', async () => {
    const till = await openTill();
    const bills = Array.from({ length: 60 }, () => orphanSale(till));
    await send(till, bills.slice(0, 50));
    await send(till, bills.slice(50));
    const first = await list(till);
    expect(first.items).toHaveLength(50);
    await settle(till, String(first.nextCursor), { action: 'dismiss', reason: 'not_sold' });
    const second = await list(till, `?cursor=${first.nextCursor}`);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map(({ id }) => id)).toEqual(
      bills.map(({ opId }) => opId).reverse(),
    );
  });

  it('ร้านอื่นและคนขายดูหรือจัดการไม่ได้', async () => {
    const [till, other] = [await openTill(), await openTill()];
    const bill = futureSale(till);
    await sendOne(till, bill);
    expect(await list(other)).toMatchObject({ billCount: 0, items: [] });
    const path = `/v1/sync/quarantine/${bill.opId}`;
    const accept = { action: 'accept', errorCode: 'wrong_time' } as const;
    expect((await other.owner.get(path)).status).toBe(404);
    expect((await resolve(other, bill.opId, accept)).status).toBe(404);
    expect((await till.client.get('/v1/sync/quarantine')).status).toBe(401);
    expect((await till.client.get(path)).status).toBe(401);
    expect((await till.client.post(`${path}/resolve`, accept)).status).toBe(401);
    expect(await count('orders', till.shopId)).toBe(0);
  });
});

describe('รับบิลตามที่ออกไปแล้ว', () => {
  it('เวลาในเครื่องผิด รับแล้วเป็นบิลเต็มใบ มีประวัติ และส่งซ้ำไม่ได้บิลเพิ่ม', async () => {
    const till = await openTill();
    const bill = futureSale(till);
    await sendOne(till, bill);
    expect(await settle(till, bill.opId, { action: 'accept', errorCode: 'wrong_time' })).toEqual({
      status: 'applied',
      item: null,
      released: 0,
    });
    expect(await saleCounts(till.shopId)).toEqual([1, 2, 1, 1, 2]);
    const [order] = await admin<{ date: string }>(
      'SELECT business_date::text AS date FROM pos.orders WHERE id = $1',
      [bill.entityId],
    );
    expect(order?.date).toBe(bill.payload.businessDate);

    expect(await sendOne(till, bill)).toMatchObject({ status: 'duplicate' });
    expect((await resolve(till, bill.opId, { action: 'retry' })).body.code).toBe(
      'quarantine_resolved',
    );
    expect(await saleCounts(till.shopId)).toEqual([1, 2, 1, 1, 2]);
    expect(await list(till)).toMatchObject({ billCount: 0, totalSatang: 0, items: [] });
    expect(await history(till)).toMatchObject([
      {
        action: 'quarantine.accept',
        actor: { id: till.staffId },
        before: { errorCode: 'wrong_time' },
        after: { result: 'applied', totalSatang: bill.payload.totalSatang },
      },
    ]);
  });

  it('วันที่ขายห่างจากเวลาขาย และอัตรา VAT ไม่ตรง ก็รับได้', async () => {
    const till = await openTill();
    const wrongDate = sale(till, { businessDate: bangkokDate(daysFromNow(-2)) });
    const wrongVat = sale(till, {}, { vatRateBp: 700 });
    await send(till, [wrongDate, wrongVat]);
    for (const [bill, errorCode] of [
      [wrongDate, 'wrong_time'],
      [wrongVat, 'vat_rate_mismatch'],
    ] as const) {
      expect(await settle(till, bill.opId, { action: 'accept', errorCode })).toMatchObject({
        status: 'applied',
      });
    }
    expect(await count('orders', till.shopId)).toBe(2);
  });

  it('เลขเกินลำดับงาน ขายก่อนเปิดกะ และออกเอกสารห่างจากเวลาขาย ก็รับได้', async () => {
    const till = await openTill();
    const wrongNo = sale(till);
    wrongNo.payload.document.docNo = 5000;
    const shiftId = randomUUID();
    const shift = shiftOpen({ ...till, shiftId });
    shift.payload = { ...(shift.payload as object), openedAt: daysFromNow(0.8) };
    const beforeShift = sale(till, { shiftId, soldAt: daysFromNow(-0.5) });
    const lateDocument = sale(till, { soldAt: daysFromNow(-0.5) });
    lateDocument.payload.document.issuedAt = daysFromNow(0.8);
    const { results } = await send(till, [wrongNo, shift, beforeShift, lateDocument, sale(till)]);
    expect(results.map(({ errorCode }) => errorCode)).toEqual([
      'wrong_document_no',
      null,
      'wrong_time',
      'wrong_time',
      null,
    ]);
    const { items } = await list(till);
    expect(items.map(({ errorDetail }) => errorDetail)).toEqual([
      'document.issuedAt',
      'shiftId',
      'document.docNo',
    ]);
    for (const [bill, errorCode] of [
      [wrongNo, 'wrong_document_no'],
      [beforeShift, 'wrong_time'],
      [lateDocument, 'wrong_time'],
    ] as const) {
      expect(await settle(till, bill.opId, { action: 'retry' })).toMatchObject({
        item: { errorCode },
      });
      expect(await settle(till, bill.opId, { action: 'accept', errorCode })).toMatchObject({
        status: 'applied',
      });
    }
    expect(await count('orders', till.shopId)).toBe(4);
    const [document] = await admin<{ no: number }>(
      'SELECT doc_no::int AS no FROM pos.documents WHERE order_id = $1',
      [wrongNo.entityId],
    );
    expect(document?.no).toBe(5000);
  });

  it('ผิดทั้งเลขและเวลา เจ้าของเห็นและรับทีละเรื่อง', async () => {
    const till = await openTill();
    const bill = futureSale(till);
    bill.payload.document.docNo = 5000;
    await sendOne(till, bill);
    const accept = (errorCode: string) => settle(till, bill.opId, { action: 'accept', errorCode });
    expect(await accept('wrong_document_no')).toMatchObject({
      status: 'quarantined',
      item: { errorCode: 'wrong_time' },
    });
    expect(await count('orders', till.shopId)).toBe(0);
    expect(await accept('wrong_time')).toMatchObject({ status: 'applied' });
    expect(await count('orders', till.shopId)).toBe(1);
  });

  it('รับเรื่องหนึ่งไม่ข้ามเรื่องที่เจ้าของยังไม่เห็น', async () => {
    const till = await openTill();
    const soldAt = daysFromNow(3);
    const bill = sale(till, { soldAt }, { vatRateBp: 700 });
    await sendOne(till, bill);
    const accept = (errorCode: string) => settle(till, bill.opId, { action: 'accept', errorCode });
    expect(await accept('wrong_time')).toMatchObject({
      status: 'quarantined',
      item: { errorCode: 'vat_rate_mismatch' },
    });
    const stale = await resolve(till, bill.opId, { action: 'accept', errorCode: 'wrong_time' });
    expect([stale.status, stale.body.code]).toEqual([409, 'quarantine_changed']);
    expect(await accept('vat_rate_mismatch')).toMatchObject({ status: 'applied' });
  });

  it('ยอดผิดหรือเลขซ้ำรับเองไม่ได้ แม้รับเรื่องเวลาแล้ว', async () => {
    const till = await openTill();
    const good = sale(till);
    const wrongAmount = sale(till);
    wrongAmount.payload.totalSatang += 1;
    const used = futureSale(till);
    used.payload.document.docNo = good.payload.document.docNo;
    await send(till, [good, wrongAmount, used]);

    const refused = await resolve(till, wrongAmount.opId, {
      action: 'accept',
      errorCode: 'amount_mismatch',
    });
    expect([refused.status, refused.body.code]).toEqual([409, 'not_acceptable']);
    expect(
      await settle(till, used.opId, { action: 'accept', errorCode: 'wrong_time' }),
    ).toMatchObject({ status: 'quarantined', item: { errorCode: 'already_exists' } });
    const { body } = await till.owner.get(`/v1/sync/quarantine/${used.opId}`);
    expect(Date.parse(body.existingSoldAt)).toBe(Date.parse(good.payload.soldAt));
    expect(await count('orders', till.shopId)).toBe(1);
    // บิลถัดไปยังรับตามปกติ
    expect(await sendOne(till, sale(till))).toMatchObject({ status: 'applied' });
  });

  it('เจ้าของสองคนกดพร้อมกัน สำเร็จคนเดียว', async () => {
    const till = await openTill();
    const bill = futureSale(till);
    await sendOne(till, bill);
    const replies = await Promise.all(
      Array.from({ length: 5 }, () =>
        resolve(till, bill.opId, { action: 'accept', errorCode: 'wrong_time' }),
      ),
    );
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await saleCounts(till.shopId)).toEqual([1, 2, 1, 1, 2]);
    expect(await history(till)).toHaveLength(1);
  });
});

describe('ตรวจอีกครั้ง', () => {
  it('รับกะแล้วบิลในกะผ่านตามลำดับ และบิลที่รออย่างอื่นยังอยู่', async () => {
    const till = await openTill();
    const shiftId = randomUUID();
    const shift = shiftOpen({ ...till, shiftId });
    shift.payload = { ...(shift.payload as object), openedAt: daysFromNow(-3) };
    const bills = [orphanSale(till, shiftId), orphanSale(till, shiftId)];
    const lost = orphanSale(till);
    await send(till, [shift, ...bills, lost]);
    expect(await list(till)).toMatchObject({ billCount: 3, otherCount: 1 });

    expect(
      await settle(till, shift.opId, { action: 'accept', errorCode: 'wrong_time' }),
    ).toMatchObject({ status: 'applied', released: 2 });
    const { items } = await list(till);
    expect(items.map(({ id }) => id)).toEqual([lost.opId]);
    const entries = await history(till);
    expect(entries.map(({ action, after }) => [action, after?.automatic])).toEqual([
      ['quarantine.retry', true],
      ['quarantine.retry', true],
      ['quarantine.accept', undefined],
    ]);
  });

  it('รับบิลก่อนกะ แล้วรับกะ บิลผ่านตามโดยไม่ต้องกดรับซ้ำ', async () => {
    const till = await openTill();
    const shiftId = randomUUID();
    const shift = shiftOpen({ ...till, shiftId });
    shift.payload = { ...(shift.payload as object), openedAt: daysFromNow(3) };
    const [seen, unseen] = [
      sale(till, { shiftId, soldAt: daysFromNow(3) }),
      sale(till, { shiftId, soldAt: daysFromNow(3) }, { vatRateBp: 700 }),
    ];
    await send(till, [shift, seen, unseen]);
    const accept = { action: 'accept', errorCode: 'wrong_time' } as const;
    for (const { opId } of [seen, unseen]) {
      expect(await settle(till, opId, accept)).toMatchObject({
        item: { errorCode: 'missing_reference' },
      });
    }
    // การตรวจซ้ำระหว่างนั้นไม่ทำให้ลืมเรื่องที่รับแล้ว
    await settle(till, seen.opId, { action: 'retry' });
    expect(await settle(till, shift.opId, accept)).toMatchObject({ released: 1 });
    // เรื่องที่เจ้าของยังไม่เห็นไม่ถูกข้าม
    const { items } = await list(till);
    expect(items.map(({ id, errorCode }) => [id, errorCode])).toEqual([
      [unseen.opId, 'vat_rate_mismatch'],
    ]);
  });

  it('บิลที่ขายก่อนนับสต๊อกแล้วผ่านทีหลัง ไม่เปลี่ยนยอดที่นับ บิลหลังนับยังตัด', async () => {
    const till = await openTill();
    const shiftId = randomUUID();
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const shift = shiftOpen({ ...till, shiftId });
    shift.payload = { ...(shift.payload as object), openedAt: minutesAgo(30) };
    const count: Send = {
      opId: randomUUID(),
      seq: till.nextSeq(),
      type: 'stock.move',
      entityId: randomUUID(),
      occurredAt: minutesAgo(10),
      payload: {
        kind: 'count',
        productId: till.productId,
        qtyMilli: 50_000,
        staffId: till.staffId,
        approvedBy: till.staffId,
      },
    };
    const bills = [20, 5].map((minutes) => sale(till, { shiftId, soldAt: minutesAgo(minutes) }));
    await send(till, [...bills, count, shift]);
    expect((await list(till)).items).toEqual([]);
    const sold = bills[1]?.payload.lines.reduce((total, { qtyMilli }) => total + qtyMilli, 0) ?? 0;
    expect(
      await admin('SELECT on_hand_milli::int AS qty FROM pos.stock_balances WHERE shop_id = $1', [
        till.shopId,
      ]),
    ).toEqual([{ qty: 50_000 - sold }]);
  });

  it('งานเก่าที่ไม่มีวันผ่านจำนวนมาก ไม่บังบิลในกะที่เพิ่งรับ', async () => {
    const till = await openTill();
    const lost = orphanSale(till);
    await sendOne(till, lost);
    // คัดลอกบิลเดิมลงฐานตรง ๆ เพราะส่งทีละใบช้าเกินไป
    await admin(
      `WITH ops AS (
         INSERT INTO pos.sync_ops
           (shop_id, op_id, device_id, device_seq, op_type, payload_hash, status, received_at)
         SELECT o.shop_id, gen_random_uuid(), o.device_id, -n, o.op_type, 'x' || n, o.status,
                o.received_at - interval '1 hour'
         FROM pos.sync_ops o, generate_series(1, 1500) n WHERE o.op_id = $1
         RETURNING shop_id, op_id)
       INSERT INTO pos.sync_quarantine
         (shop_id, op_id, payload, error_code, error_detail, entity_id, occurred_at)
       SELECT ops.shop_id, ops.op_id, q.payload, q.error_code, q.error_detail, ops.op_id,
              q.occurred_at
       FROM ops, pos.sync_quarantine q WHERE q.op_id = $1`,
      [lost.opId],
    );
    const shiftId = randomUUID();
    const shift = shiftOpen({ ...till, shiftId });
    shift.payload = { ...(shift.payload as object), openedAt: daysFromNow(-3) };
    const bills = [orphanSale(till, shiftId), orphanSale(till, shiftId)];
    await send(till, [shift, ...bills]);
    const startedAt = Date.now();
    expect(
      await settle(till, shift.opId, { action: 'accept', errorCode: 'wrong_time' }),
    ).toMatchObject({ status: 'applied', released: 2 });
    expect(Date.now() - startedAt).toBeLessThan(4000);

    // ครั้งถัดไปทำต่อจากเดิม ไม่เริ่มที่งานเดิมซ้ำ
    const checked = async () => {
      const [row] = await admin<{ count: number }>(
        `SELECT count(checked_at)::int AS count FROM pos.sync_quarantine
         WHERE shop_id = $1 AND resolved_at IS NULL`,
        [till.shopId],
      );
      return row?.count ?? 0;
    };
    const first = await checked();
    expect(first).toBeGreaterThan(0);
    const next = futureSale(till);
    await sendOne(till, next);
    await settle(till, next.opId, { action: 'accept', errorCode: 'wrong_time' });
    expect(await checked()).toBeGreaterThan(first);
  });

  it('แก้ต้นเหตุแล้วผ่าน ยังไม่แก้ก็อยู่ที่เดิมและมีประวัติ', async () => {
    const till = await openTill();
    const shiftId = randomUUID();
    const bill = orphanSale(till, shiftId);
    await sendOne(till, bill);
    const retry = () => settle(till, bill.opId, { action: 'retry' });
    expect(await retry()).toMatchObject({
      status: 'quarantined',
      item: { errorCode: 'missing_reference', errorDetail: 'shiftId' },
    });
    await admin(
      `INSERT INTO pos.shifts
         (shop_id, id, register_id, device_id, opened_by, opened_at, opening_float_satang)
       VALUES ($1, $2, $3, $4, $5, now(), 0)`,
      [till.shopId, shiftId, till.registerId, till.deviceId, till.staffId],
    );
    expect(await retry()).toMatchObject({ status: 'applied' });
    expect((await history(till)).map(({ after }) => after?.result)).toEqual([
      'applied',
      'missing_reference',
    ]);
  });
});

describe('ปิดเรื่องโดยไม่นับ', () => {
  it('ต้องมีเหตุผล เนื้อหายังอยู่ และไม่กลับมาเมื่อส่งซ้ำ', async () => {
    const till = await openTill();
    const bill = orphanSale(till);
    await sendOne(till, bill);
    for (const decision of [
      { action: 'dismiss' },
      { action: 'dismiss', reason: 'ไม่รู้' },
      { action: 'dismiss', reason: 'other', note: '  ' },
      { action: 'dismiss', reason: 'other', note: 'ลอง\0ระบบ' },
    ]) {
      expect((await resolve(till, bill.opId, decision as ResolveQuarantine)).status).toBe(400);
    }
    expect(
      await settle(till, bill.opId, { action: 'dismiss', reason: 'other', note: 'ลองระบบ' }),
    ).toEqual({ status: 'dismissed', item: null, released: 0 });
    expect(await sendOne(till, bill)).toMatchObject({ status: 'quarantined' });
    expect(await list(till)).toMatchObject({ billCount: 0, items: [] });
    const [kept] = await admin(
      `SELECT payload->>'total_satang' AS total, resolution FROM pos.sync_quarantine
       WHERE op_id = $1`,
      [bill.opId],
    );
    expect(kept).toEqual({ total: String(bill.payload.totalSatang), resolution: 'dismissed' });
    expect(await count('orders', till.shopId)).toBe(0);
    expect(await history(till)).toMatchObject([
      { action: 'quarantine.dismiss', after: { reason: 'other', note: 'ลองระบบ' } },
    ]);
  });
});

describe('งานที่รหัสหรือลำดับชนกัน', () => {
  it('ตรวจอีกครั้งแล้วเป็นบิล เครื่องส่งงานถัดไปได้ และส่งงานเดิมซ้ำไม่ได้บิลเพิ่ม', async () => {
    const till = await openTill();
    // ลำดับชนสองงาน และรหัสงานชนหนึ่งงาน เลขของงานที่ชนต้องไม่เกินลำดับที่ใช้ซ้ำ
    const reused = [sale(till), sale(till)];
    const original = sale(till);
    const sameSeq = reused.map((bill) => ({ ...bill, seq: original.seq }));
    const sameId = { ...sale(till), opId: original.opId };
    const { results } = await send(till, [original, ...sameSeq, sameId]);
    expect(results.map(({ status }) => status)).toEqual([
      'applied',
      'quarantined',
      'quarantined',
      'quarantined',
    ]);

    const { items, billCount } = await list(till);
    expect(billCount).toBe(3);
    expect(items.map(({ errorCode }) => errorCode)).toEqual(Array(3).fill('operation_conflict'));
    const replies = await Promise.all(items.map(({ id }) => settle(till, id, { action: 'retry' })));
    expect(replies.map(({ status }) => status)).toEqual(Array(3).fill('applied'));
    expect(await count('orders', till.shopId)).toBe(4);
    const added = await admin(
      `SELECT device_seq::int AS seq FROM pos.sync_ops
       WHERE device_id = $1 AND device_seq < 0 ORDER BY 1`,
      [till.deviceId],
    );
    expect(added).toEqual([{ seq: -3 }, { seq: -2 }, { seq: -1 }]);

    await send(till, [original, ...sameSeq, sameId, sale(till)]);
    expect(await count('orders', till.shopId)).toBe(5);
    expect(await list(till)).toMatchObject({ billCount: 0 });
  });

  it('ยังไม่ผ่านก็อยู่ในรายการพร้อมสาเหตุจริง และปิดเรื่องได้', async () => {
    const till = await openTill();
    const original = sale(till);
    const changed = { ...sale(till), opId: original.opId, entityId: original.entityId };
    const dismissed = { ...sale(till), seq: original.seq };
    await send(till, [original, changed, dismissed]);
    const { items } = await list(till);
    await settle(till, String(items[0]?.id), { action: 'dismiss', reason: 'sold_again' });
    const result = await settle(till, String(items[1]?.id), { action: 'retry' });
    expect(result).toMatchObject({
      status: 'quarantined',
      item: { errorCode: 'already_exists', totalSatang: changed.payload.totalSatang },
    });
    expect((await list(till)).items).toEqual([result.item]);
    expect(await count('orders', till.shopId)).toBe(1);
  });
});

describe('บิลค้างจากเครื่องที่ถูกถอด', () => {
  const acceptAll = async (till: Till, lastId: string) =>
    (
      await till.owner.post('/v1/sync/quarantine/accept-revoked', {
        deviceId: till.deviceId,
        lastId,
      })
    ).body;

  it('กดรับทั้งหมดครั้งเดียว เฉพาะที่เห็นตอนกด และเรื่องอื่นยังรอให้ตัดสิน', async () => {
    const till = await openTill();
    const shiftId = randomUUID();
    const late = [
      shiftOpen({ ...till, shiftId }),
      orphanSale(till, shiftId),
      sale(till),
      futureSale(till),
    ];
    await revoke(till);
    await send(till, late);
    const page = await list(till);
    expect(page).toMatchObject({ billCount: 3, otherCount: 1, items: [] });
    expect(page.revokedDevices).toMatchObject([
      { deviceId: till.deviceId, label: 'แท็บเล็ตสมมติ', billCount: 3, otherCount: 1 },
    ]);
    const seen = String(page.revokedDevices[0]?.lastId);
    expect((await list(till, `?device_id=${till.deviceId}`)).items).toHaveLength(4);
    const unseen = sale(till);
    await sendOne(till, unseen);

    expect(await acceptAll(till, seen)).toEqual({
      accepted: 3,
      failed: 1,
      remaining: 0,
      released: 0,
    });
    expect(await count('orders', till.shopId)).toBe(2);
    const after = await list(till);
    expect(after.items).toMatchObject([{ id: late[3]?.opId, errorCode: 'wrong_time' }]);
    expect(after.revokedDevices).toMatchObject([{ billCount: 1, lastId: unseen.opId }]);
    expect(await acceptAll(till, seen)).toMatchObject({ accepted: 0, remaining: 0 });
  });

  it('ตรวจอีกครั้งไม่ทำให้บิลของเครื่องที่ถูกถอดผ่านเอง', async () => {
    const till = await openTill();
    const reused = sale(till);
    const original = sale(till);
    await sendOne(till, original);
    await revoke(till);
    const bill = sale(till);
    const conflict = { ...reused, seq: original.seq };
    await send(till, [bill, conflict]);
    expect(await settle(till, bill.opId, { action: 'retry' })).toMatchObject({
      status: 'quarantined',
      item: { errorCode: 'device_revoked' },
    });
    const { items } = await list(till);
    const moved = await settle(till, String(items[0]?.id), { action: 'retry' });
    expect(moved).toMatchObject({
      status: 'quarantined',
      item: { errorCode: 'device_revoked' },
    });
    expect(await count('orders', till.shopId)).toBe(1);
    const accept = { action: 'accept', errorCode: 'device_revoked' } as const;
    expect(await settle(till, String(moved.item?.id), accept)).toMatchObject({ status: 'applied' });
    expect(await count('orders', till.shopId)).toBe(2);
  });

  it('รับงานของเครื่องในร้านอื่นไม่ได้', async () => {
    const [till, other] = [await openTill(), await openTill()];
    await revoke(till);
    const bill = sale(till);
    await sendOne(till, bill);
    const { body } = await other.owner.post('/v1/sync/quarantine/accept-revoked', {
      deviceId: till.deviceId,
      lastId: bill.opId,
    });
    expect(body).toMatchObject({ accepted: 0, remaining: 0 });
    expect(await count('orders', till.shopId)).toBe(0);
  });
});

it('เครื่องได้จำนวนที่ยังไม่จัดการของตัวเอง และลดหลังเจ้าของจัดการ', async () => {
  const shop = await openShop();
  const { body: register } = await shop.owner.post('/v1/registers', { name: 'จุดสอง' });
  const till = await prepareTill(shop, randomUUID());
  const other = await prepareTill({ ...shop, registerId: register.id }, randomUUID());
  const bill = orphanSale(till);
  const original = shiftOpen({ ...till, shiftId: randomUUID() });
  const conflict = { ...shiftOpen({ ...till, shiftId: randomUUID() }), seq: original.seq };
  expect(await send(till, [bill, original, conflict])).toMatchObject({ quarantined: 2 });
  expect(await send(other, [])).toMatchObject({ quarantined: 0 });
  await settle(till, bill.opId, { action: 'dismiss', reason: 'not_sold' });
  expect((await till.client.get('/v1/sync/pull?from=0')).body.quarantined).toBe(1);
});
