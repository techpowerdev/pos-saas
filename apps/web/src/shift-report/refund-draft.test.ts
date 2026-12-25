import type { RefundReason } from '@pos/core';
import { expect, it } from 'vitest';
import type { BillDetail } from '../sync/index.ts';
import {
  draftLines,
  type GoodsChoice,
  type GoodsState,
  goodsAfter,
  goodsState,
  pickAll,
  pickedLines,
  usualMethod,
} from './refund-draft.ts';

const sold = (sellBy: 'piece' | 'weight', qtyMilli: number) =>
  ({ name: 'สมมติ', unitName: 'กก.', sellBy, qtyMilli, modifiers: [] }) as unknown;
const bill = (refunded: BillDetail['refunded']) =>
  ({
    order: { lines: [sold('piece', 3000), sold('weight', 850), sold('piece', 1000)] },
    refunded,
  }) as Pick<BillDetail, 'order' | 'refunded'>;

it('ทั้งบิลคือทุกอย่างที่เหลือ รายการที่คืนครบแล้วไม่ถูกส่งซ้ำ', () => {
  const lines = draftLines(
    bill([
      { lineNo: 1, qtyMilli: 1000, netSatang: 100 },
      { lineNo: 3, qtyMilli: 1000, netSatang: 100 },
    ]),
  );
  expect(lines.map(({ leftMilli, isWhole }) => [leftMilli, isWhole])).toEqual([
    [2000, false],
    [850, true],
    [0, false],
  ]);
  expect(pickedLines(pickAll(lines), lines)).toEqual([
    { lineNo: 1, qtyMilli: 2000 },
    { lineNo: 2, qtyMilli: 850 },
  ]);
});

it('เลือกไว้แล้วยอดที่เหลือลดลง เลือกได้ไม่เกินที่เหลือ', () => {
  const lines = draftLines(bill([{ lineNo: 1, qtyMilli: 2000, netSatang: 100 }]));
  expect(pickedLines({ 1: 3000 }, lines)).toEqual([{ lineNo: 1, qtyMilli: 1000 }]);
});

it('เลือกวิธีคืนตามวิธีที่จ่ายมากสุด พร้อมเพย์คืนด้วยการโอน', () => {
  const paid = (method: 'cash' | 'promptpay' | 'transfer' | 'card', amountSatang: number) => ({
    method,
    amountSatang,
  });
  expect(usualMethod([])).toBe('cash');
  expect(usualMethod([paid('promptpay', 100)])).toBe('transfer');
  expect(usualMethod([paid('card', 100), paid('cash', 50)])).toBe('card');
  expect(usualMethod([paid('cash', 100), paid('transfer', 100)])).toBe('cash');
});

it('ไม่เดาว่าทำไปแล้วหรือยัง ยกเว้นสินค้ามีปัญหา', () => {
  const after = (reasons: RefundReason[], answer: GoodsState | null) =>
    goodsState(
      reasons.reduce<GoodsChoice>((choice, reason) => goodsAfter(reason, choice), {
        answer,
        isAssumed: false,
      }),
    );
  expect(after(['changed_mind'], null)).toBeNull();
  expect(after(['wrong_item'], 'fresh')).toBe('fresh');
  expect(after(['defective'], null)).toBe('used');
  expect(after(['defective'], 'fresh')).toBe('used');
  expect(after(['defective', 'changed_mind'], null)).toBeNull();
  expect(after(['defective', 'changed_mind'], 'fresh')).toBe('fresh');
});
