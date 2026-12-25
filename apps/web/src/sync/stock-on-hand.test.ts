import type { StockMove } from '@pos/core';
import { expect, it } from 'vitest';
import { localStock, onHandOf } from './stock-on-hand.ts';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [soda, chips] = [id(1), id(2)];
const occurredAt = '2026-12-24T09:00:00.000Z';

type Work = Parameters<typeof localStock>[1][number];
const work = (seq: number, type: string, payload: Work['payload'], sent = false): Work => ({
  opId: id(100 + seq),
  entityId: id(200 + seq),
  seq,
  ...(!sent && { pendingSeq: seq }),
  type,
  occurredAt,
  payload,
});
const sale = (seq: number, qtyMilli: number, { trackStock = true, sent = false } = {}) =>
  work(
    seq,
    'order.create',
    { lines: [{ productId: soda, trackStock, qtyMilli, name: 'โซดา' }] },
    sent,
  );
const move = (seq: number, kind: StockMove['kind'], qtyMilli: number, sent = false) =>
  work(
    seq,
    'stock.move',
    { kind, productId: soda, qtyMilli, staffId: id(9), approvedBy: null },
    sent,
  );
const snapshot = (lastSeq: number, onHandMilli: number) => ({
  serverTime: occurredAt,
  lastSeq,
  onHand: { [soda]: onHandMilli },
});

it('บวกเฉพาะงานที่ลำดับใหม่กว่ายอด แม้งานนั้นส่งแล้ว', () => {
  const operations = [
    sale(1, 1000, { sent: true }),
    sale(2, 1000, { sent: true }),
    move(3, 'receive', 5000),
  ];
  expect(onHandOf(localStock(snapshot(1, 10_000), operations), soda)).toBe(14_000);
  expect(onHandOf(localStock(snapshot(2, 9000), operations), soda)).toBe(14_000);
  expect(onHandOf(localStock(snapshot(3, 14_000), operations), soda)).toBe(14_000);
});

it('นับใหม่ตั้งยอดแทนของเดิม แล้วขายต่อหักจากที่นับ และติดลบได้', () => {
  const operations = [move(1, 'waste', 3000), move(2, 'count', 2000), sale(3, 2500)];
  expect(onHandOf(localStock(snapshot(0, 10_000), operations), soda)).toBe(-500);
});

it('ยังไม่เคยได้ยอดคือไม่รู้ ไม่ใช่ 0 จนกว่าจะนับเอง', () => {
  expect(onHandOf(localStock(undefined, [sale(1, 1000)]), soda)).toBeNull();
  expect(onHandOf(localStock(undefined, [move(1, 'count', 4000), sale(2, 1000)]), soda)).toBe(3000);
  expect(onHandOf(localStock(snapshot(0, 0), []), chips)).toBe(0);
});

it('สินค้าที่ไม่ตัดสต๊อกและงานที่อ่านไม่ได้ไม่มีผล', () => {
  const operations = [
    sale(1, 1000, { trackStock: false }),
    work(2, 'order.create', { items: [] }),
    work(3, 'stock.move', { kind: 'ใหม่' }),
    work(4, 'shift.open', null),
  ];
  const stock = localStock(snapshot(0, 5000), operations);
  expect(onHandOf(stock, soda)).toBe(5000);
  expect(stock.unsent).toEqual([]);
});

it('บอกงานที่ยังไม่ส่ง ใหม่สุดก่อน รวมงานที่เซิร์ฟเวอร์ข้ามไป', () => {
  const { unsent } = localStock(snapshot(3, 5000), [
    move(1, 'receive', 1000),
    sale(2, 1000, { sent: true }),
    sale(4, 2000),
    move(5, 'count', 0),
  ]);
  expect(unsent).toMatchObject([
    { reason: 'count', countedMilli: 0 },
    { reason: 'sale', deltaMilli: -2000 },
    { reason: 'receive', deltaMilli: 1000, id: id(201) },
  ]);
});

it('ไม่ว่ายอดจากเซิร์ฟเวอร์รวมงานถึงลำดับไหน ยอดบนจอเท่ากันเสมอ', () => {
  let random = 7;
  const next = (max: number) => {
    random = (random * 48_271) % 2_147_483_647;
    return random % max;
  };
  const kinds = ['receive', 'waste', 'own_use', 'count'] as const;
  for (let round = 0; round < 200; round += 1) {
    const operations: Work[] = [];
    const truth = [next(50_000)];
    for (let seq = 1; seq <= 12; seq += 1) {
      const qty = next(9000) + 1;
      const before = truth.at(-1) ?? 0;
      const kind = kinds[next(6)];
      operations.push(kind ? move(seq, kind, qty) : sale(seq, qty));
      if (kind === 'count') truth.push(qty);
      else truth.push(before + (kind === 'receive' ? qty : -qty));
    }
    for (const [lastSeq, onHand] of truth.entries()) {
      expect(onHandOf(localStock(snapshot(lastSeq, onHand), operations), soda)).toBe(truth.at(-1));
    }
  }
});

it('คืนเงินแล้วของกลับเข้า เฉพาะที่ยังไม่ได้ใช้และสินค้าตัดสต๊อก', () => {
  const refund = (seq: number, restock: boolean, trackStock: boolean): Work => ({
    ...work(seq, 'refund.create', {
      orderId: id(201),
      shiftId: id(9),
      kind: 'refund',
      reason: 'changed_mind',
      method: 'cash',
      staffId: id(9),
      approvedBy: id(9),
      refundedAt: occurredAt,
      businessDate: '2026-12-24',
      totalSatang: 1200,
      lines: [
        {
          lineNo: 2,
          qtyMilli: 1000,
          netSatang: 1200,
          restock,
          refundedQtyMilli: 0,
          refundedSatang: 0,
        },
      ],
      document: { id: id(9), seriesId: id(9), docNo: 1, taxProfileId: id(9), issuedAt: occurredAt },
    }),
    refundedBill: {
      documentNo: 'R01A-000001',
      lines: [
        {
          lineNo: 2,
          productId: soda,
          name: 'โซดา',
          sellBy: 'piece',
          unitName: 'ขวด',
          modifiers: [],
          trackStock,
        },
      ],
    },
  });
  const after = (restock: boolean, trackStock: boolean) =>
    localStock(snapshot(0, 10_000), [sale(1, 3000), refund(2, restock, trackStock)]);
  expect(onHandOf(after(true, true), soda)).toBe(8000);
  expect(after(true, true).unsent[0]).toMatchObject({ reason: 'refund', deltaMilli: 1000 });
  expect(onHandOf(after(false, true), soda)).toBe(7000);
  expect(onHandOf(after(true, false), soda)).toBe(7000);
});
