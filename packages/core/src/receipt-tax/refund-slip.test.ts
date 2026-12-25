import { expect, it } from 'vitest';
import { receiptText } from './receipt.ts';
import { composeRefundSlip, type RefundSlipSource } from './refund-slip.ts';

const sold = { productId: 'p', sellBy: 'piece', unitName: 'แก้ว', trackStock: false } as const;
const line = { restock: true, refundedQtyMilli: 0, refundedSatang: 0 };
const source: RefundSlipSource = {
  document: { prefix: 'V01A', docNo: 7 },
  shopName: 'ร้านสมมติ',
  timeZone: 'Asia/Bangkok',
  taxProfile: { legalName: null, taxId: null, address: null },
  registerCode: '01',
  staffName: 'ฝน',
  approverName: 'สมชาย',
  bill: {
    documentNo: 'R01A-000593',
    lines: [
      { ...sold, lineNo: 1, name: 'ลาเต้เย็น', modifiers: ['ใหญ่', 'หวานน้อย'] },
      { ...sold, lineNo: 2, name: 'ครัวซองต์', modifiers: [] },
      { ...sold, lineNo: 3, name: 'กล้วย', modifiers: [], sellBy: 'weight', unitName: 'กก.' },
    ],
  },
  refund: {
    refundedAt: '2026-12-24T10:41:00Z',
    method: 'cash',
    reason: 'changed_mind',
    totalSatang: 9475,
    lines: [
      { ...line, lineNo: 1, qtyMilli: 1000, netSatang: 6500 },
      { ...line, lineNo: 3, qtyMilli: 850, netSatang: 2975 },
    ],
  },
};

it('มีเลขใบคืน บิลเดิม รายการที่คืน ยอด วิธี เหตุผล คนทำ และผู้อนุมัติ', () => {
  expect(receiptText(composeRefundSlip(source))).toEqual([
    'ร้านสมมติ',
    'ใบคืนเงิน',
    'V01A-000007 24/12/2569 17:41',
    'จุดคิดเงิน 01 โดย ฝน',
    'อ้างบิล R01A-000593',
    '1 ลาเต้เย็น 65.00',
    'ใหญ่, หวานน้อย',
    '0.85 กก. กล้วย 29.75',
    'รวมคืน 94.75',
    'คืนเงินสด',
    'เหตุผล ลูกค้าเปลี่ยนใจ',
    'อนุมัติโดย สมชาย',
  ]);
});

it('ไม่บอก VAT และไม่เรียกว่าใบลดหนี้หรือใบกำกับภาษี แม้ร้านจด VAT', () => {
  const taxProfile = { legalName: 'บริษัท สมมติ', taxId: '0000000000001', address: '1 ถ.สมมติ' };
  const text = receiptText(composeRefundSlip({ ...source, taxProfile, approverName: null }));
  expect(text.join()).toContain('0000000000001');
  expect(text.join()).not.toMatch(/VAT|ภาษีมูลค่าเพิ่ม|ใบลดหนี้|ใบกำกับภาษี|อนุมัติโดย/);
});

it('ไม่มีชื่อของรายการที่คืน ให้หยุด ไม่ออกใบที่ขาดรายการ', () => {
  const bill = { ...source.bill, lines: source.bill.lines.slice(0, 1) };
  expect(() => composeRefundSlip({ ...source, bill })).toThrow(RangeError);
});
