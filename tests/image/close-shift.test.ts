import { randomUUID } from 'node:crypto';
import type { AuditPage, QuarantinePage, ShiftClose } from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { newShiftClose } from '../../apps/web/src/sync/shift-close.ts';
import { createHelpers, startApp } from './account-client.ts';
import {
  addProduct,
  admin,
  bangkokDate,
  createTills,
  daysFromNow,
  now,
  type Send,
  sale,
  send,
  sendOne,
  shiftOpen,
  type Till,
} from './till.ts';

const running = startApp();
const helpers = createHelpers(running);
const { openTill, prepareTill } = createTills(helpers);
afterAll(running.close);

/** งานที่แอปสร้างจริง เงินทอนตั้งต้นของทุกกะคือ 1,000 บาท */
function closing(till: Till, values: Partial<ShiftClose> = {}, shiftId = till.shiftId): Send {
  const countedSatang = values.countedSatang ?? 100_000;
  const expectedSatang = values.expectedSatang ?? 100_000;
  const { countTimes = 1, firstCountedSatang = countedSatang } = values;
  const operation = newShiftClose(
    {
      opId: randomUUID(),
      shiftId,
      closedBy: values.closedBy ?? till.staffId,
      closedAt: values.closedAt ?? now(),
      countedSatang,
      expectedSatang,
      reason: values.reason ?? null,
    },
    {
      countTimes,
      firstCountedSatang,
      firstExpectedSatang: expectedSatang,
    },
  );
  return { ...operation, seq: till.nextSeq() };
}
const closingsOf = (shopId: string) =>
  admin<{ shift_id: string; counted_satang: string; difference_satang: string; note: string }>(
    `SELECT shift_id, counted_satang::text, difference_satang::text, note
     FROM pos.shift_closings WHERE shop_id = $1`,
    [shopId],
  );
const history = async (till: Pick<Till, 'owner'>) => {
  const from = bangkokDate(daysFromNow(-25));
  const { body } = await till.owner.get(`/v1/audit-logs?from=${from}&topic=money`);
  return (body as AuditPage).entries.filter(({ action }) => action.startsWith('shift.'));
};
const quarantined = async (till: Till) =>
  ((await till.owner.get('/v1/sync/quarantine')).body as QuarantinePage).items;

let till: Till;
beforeEach(async () => {
  till = await openTill();
});

describe('รับการปิดกะ', () => {
  it('บันทึกยอดและประวัติ ส่งซ้ำได้การปิดเดียว และร้านอื่นมองไม่เห็น', async () => {
    const bill = sale(till);
    const { totalSatang } = bill.payload;
    const expectedSatang = 100_000 + totalSatang;
    const close = closing(till, {
      countedSatang: expectedSatang - 2000,
      expectedSatang,
      reason: 'wrong_change',
      countTimes: 2,
      firstCountedSatang: expectedSatang - 5000,
    });
    const { results } = await send(till, [bill, close]);
    expect(results).toMatchObject([{ status: 'applied' }, { status: 'applied' }]);
    expect(await sendOne(till, close)).toMatchObject({ status: 'duplicate' });
    expect(await closingsOf(till.shopId)).toEqual([
      {
        shift_id: till.shiftId,
        counted_satang: String(expectedSatang - 2000),
        difference_satang: '-2000',
        note: 'wrong_change',
      },
    ]);
    const entries = await history(till);
    expect(entries).toMatchObject([
      { action: 'shift.close', actor: { id: till.staffId }, occurredAt: close.occurredAt },
      { action: 'shift.open', actor: { id: till.staffId }, after: { openingFloatSatang: 100_000 } },
    ]);
    // ยอดของเครื่องและเซิร์ฟเวอร์ตรงกัน จึงไม่มียอดที่ระบบคิด
    expect(entries[0]?.after).toEqual({
      countedSatang: expectedSatang - 2000,
      expectedSatang,
      differenceSatang: -2000,
      reason: 'wrong_change',
      countTimes: 2,
      firstCountedSatang: expectedSatang - 5000,
      firstExpectedSatang: expectedSatang,
    });
    expect((await history(await openTill())).map(({ action }) => action)).toEqual(['shift.open']);
  });

  it('ปิดตอนไม่มีเน็ตเกิน 14 วันแล้วส่งทีหลัง เซิร์ฟเวอร์รับ', async () => {
    await admin(`UPDATE pos.shops SET created_at = now() - interval '60 days' WHERE id = $1`, [
      till.shopId,
    ]);
    const shiftId = randomUUID();
    const open = shiftOpen({ ...till, shiftId });
    const openedAt = daysFromNow(-20);
    open.payload = { openedBy: till.staffId, openedAt, openingFloatSatang: 100_000 };
    const close = closing(till, { closedAt: daysFromNow(-19) }, shiftId);
    const { results } = await send(till, [open, close]);
    expect(results.map(({ status }) => status)).toEqual(['applied', 'applied']);
  });

  it('ปิดกะเดิมสองครั้งด้วยคนละงาน งานหลังถูกกัก', async () => {
    expect(await sendOne(till, closing(till))).toMatchObject({ status: 'applied' });
    expect(await sendOne(till, closing(till, { countedSatang: 1 }))).toMatchObject({
      status: 'quarantined',
      errorCode: 'already_exists',
    });
    expect(await closingsOf(till.shopId)).toMatchObject([{ counted_satang: '100000' }]);
  });

  it('ปิดกะของเครื่องอื่นหรือร้านอื่นไม่ได้', async () => {
    const shop = await helpers.openShop();
    const productId = await addProduct(shop.shopId);
    const till = await prepareTill(shop, productId);
    await shop.owner.post('/v1/registers', { name: 'จุดที่สอง' });
    const { body } = await shop.owner.get('/v1/registers');
    const sameShop = await prepareTill({ ...shop, registerId: body.registers[1].id }, productId);
    const otherShop = await openTill();
    for (const { shiftId } of [sameShop, otherShop]) {
      expect(await sendOne(till, closing(till, {}, shiftId))).toMatchObject({
        status: 'quarantined',
        errorCode: 'missing_reference',
      });
    }
    expect(await closingsOf(till.shopId)).toEqual([]);
    expect(await closingsOf(otherShop.shopId)).toEqual([]);
  });

  it('คนปิดที่ไม่ใช่พนักงานของร้านถูกกัก', async () => {
    const { staffId: closedBy } = await openTill();
    expect(await sendOne(till, closing(till, { closedBy }))).toMatchObject({
      status: 'quarantined',
      errorCode: 'missing_reference',
    });
  });
});

describe('บิลและกะที่ถูกกัก', () => {
  it('บิลถูกกัก ยังรับการปิดกะและบอกยอดของระบบ แล้วรับบิลทีหลังได้โดยเอกสารไม่เปลี่ยน', async () => {
    const bill = sale(till, { soldAt: daysFromNow(3) });
    const expectedSatang = 100_000 + bill.payload.totalSatang;
    const close = closing(till, { countedSatang: expectedSatang, expectedSatang });
    const { results } = await send(till, [bill, close]);
    expect(results.map(({ status }) => status)).toEqual(['quarantined', 'applied']);
    const [entry] = await history(till);
    expect(entry?.after).toMatchObject({ expectedSatang, systemExpectedSatang: 100_000 });
    const before = await closingsOf(till.shopId);
    const { body } = await till.owner.post(`/v1/sync/quarantine/${bill.opId}/resolve`, {
      action: 'accept',
      errorCode: 'wrong_time',
    });
    expect(body).toMatchObject({ status: 'applied' });
    expect(await closingsOf(till.shopId)).toEqual(before);
  });

  it('เจ้าของรับงานเปิดกะที่ถูกกักแล้ว บิลและการปิดกะที่รออยู่ผ่านตามด้วยยอดที่ครบ', async () => {
    const next = { ...till, shiftId: randomUUID() };
    const open = shiftOpen(next);
    open.payload = {
      openedBy: till.staffId,
      openedAt: daysFromNow(1.5),
      openingFloatSatang: 100_000,
    };
    const bill = sale(next, { soldAt: daysFromNow(0.9) });
    const expectedSatang = 100_000 + bill.payload.totalSatang;
    const closedAt = daysFromNow(0.95);
    const close = closing(next, { countedSatang: expectedSatang, expectedSatang, closedAt });
    const { results } = await send(till, [open, bill, close]);
    expect(results.map(({ errorCode }) => errorCode)).toEqual([
      'wrong_time',
      'missing_reference',
      'missing_reference',
    ]);
    expect(await quarantined(till)).toContainEqual(
      expect.objectContaining({ type: 'shift.close', staffName: expect.any(String) }),
    );
    const { body } = await till.owner.post(`/v1/sync/quarantine/${open.opId}/resolve`, {
      action: 'accept',
      errorCode: 'wrong_time',
    });
    expect(body).toMatchObject({ status: 'applied', released: 2 });
    const entry = (await history(till)).find(({ action }) => action === 'shift.close');
    expect(entry?.after).not.toHaveProperty('systemExpectedSatang');
  });

  it('เวลาปิดก่อนเวลาเปิดเกิน 1 วันถูกกัก เจ้าของกดรับได้', async () => {
    await admin(`UPDATE pos.shops SET created_at = now() - interval '60 days' WHERE id = $1`, [
      till.shopId,
    ]);
    const close = closing(till, { closedAt: daysFromNow(-2) });
    expect(await sendOne(till, close)).toMatchObject({ errorCode: 'wrong_time' });
    expect(await quarantined(till)).toMatchObject([{ errorDetail: 'shiftId' }]);
    const { body } = await till.owner.post(`/v1/sync/quarantine/${close.opId}/resolve`, {
      action: 'accept',
      errorCode: 'wrong_time',
    });
    expect(body).toMatchObject({ status: 'applied' });
  });

  it('เจ้าของปิดเรื่องงานเปิดกะไปแล้ว เปิดกะใหม่แล้วบิลและการปิดกะผ่าน', async () => {
    const lost = { ...till, shiftId: randomUUID() };
    const open = shiftOpen(lost);
    open.payload = {
      openedBy: till.staffId,
      openedAt: daysFromNow(5),
      openingFloatSatang: 100_000,
    };
    expect(await sendOne(till, open)).toMatchObject({ errorCode: 'wrong_time' });
    await till.owner.post(`/v1/sync/quarantine/${open.opId}/resolve`, {
      action: 'dismiss',
      reason: 'other',
      note: 'ทดสอบ',
    });
    const fresh = { ...till, shiftId: randomUUID() };
    const bill = sale(fresh);
    const expectedSatang = 100_000 + bill.payload.totalSatang;
    const { results } = await send(till, [
      closing(lost),
      shiftOpen(fresh),
      bill,
      closing(fresh, { countedSatang: expectedSatang, expectedSatang }),
    ]);
    expect(results.map(({ status }) => status)).toEqual([
      'quarantined',
      'applied',
      'applied',
      'applied',
    ]);
  });
});
