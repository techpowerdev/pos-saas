import { describe, expect, it } from 'vitest';
import type { OrderCreate } from '../sync/index.ts';
import { type BillInput, calculateBill } from './bill.ts';
import { createRandom, randomBillInput } from './random-bill.test-helper.ts';
import { composeReceipt, type ReceiptSource, receiptText } from './receipt.ts';

const id = '01900000-0000-7000-8000-000000000001';
const at = '2026-12-24T10:34:00Z';

type LineInfo = Partial<Pick<OrderCreate['lines'][number], 'name' | 'sellBy' | 'unitName'>> & {
  options?: string[];
};
type Paid = [method: OrderCreate['payments'][number]['method'], baht: number, tendered?: number];

function sourceOf(
  bill: Partial<BillInput> & Pick<BillInput, 'lines'>,
  {
    items = [],
    payments = [],
    ...rest
  }: { items?: LineInfo[]; payments?: Paid[] } & Partial<
    Pick<OrderCreate, 'queueNo' | 'channel' | 'table'>
  > = {},
): ReceiptSource {
  const { lines, ...totals } = calculateBill({ vatRateBp: null, ...bill });
  return {
    order: {
      ...totals,
      shiftId: id,
      staffId: id,
      channel: 'counter',
      queueNo: null,
      soldAt: at,
      businessDate: '2026-12-24',
      note: null,
      discountApprovedBy: null,
      ...rest,
      lines: lines.map((line, index) => {
        const { options = [], ...item } = items[index] ?? {};
        return {
          ...line,
          productId: id,
          name: 'สินค้าสมมติ',
          sellBy: 'piece' as const,
          unitName: 'ชิ้น',
          trackStock: true,
          modifiers: options.map((name) => ({ name, priceSatang: 0 })),
          ...item,
        };
      }),
      payments: payments.map(([method, baht, tendered]) => ({
        method,
        amountSatang: baht * 100,
        tenderedSatang: method === 'cash' ? (tendered ?? baht) * 100 : null,
        confirmedBy: 'staff' as const,
        externalRef: null,
        paidAt: at,
      })),
      document: {
        id,
        seriesId: id,
        docNo: 593,
        docType: 'receipt',
        taxProfileId: id,
        rdMachineCode: null,
        issuedAt: at,
      },
    },
    document: { prefix: 'R01A', docNo: 593 },
    shopName: 'ร้านสมมติ',
    timeZone: 'Asia/Bangkok',
    taxProfile: { legalName: null, taxId: null, address: null },
    registerCode: '01',
    staffName: 'ฝน',
    isPractice: false,
  };
}
const goods = (baht: number, qtyMilli = 1000) => ({
  unitPriceSatang: Math.round(baht * 100),
  modifiersSatang: 0,
  qtyMilli,
  taxCategory: 'vat' as const,
});
const textOf = (source: ReceiptSource) => receiptText(composeReceipt(source));
/** ตั้งแต่ยอดรวมจนถึงก่อนข้อความท้ายใบ */
const paidPart = (source: ReceiptSource) => {
  const text = textOf(source);
  return text.slice(text.findIndex((line) => line.startsWith('รวม ')) + 1, -1);
};

describe('ตารางตัวอย่างใน spec C1', () => {
  it('1 ตัวเลือกและราคาต่อหน่วย', () => {
    const line = { ...goods(65, 2000), modifiersSatang: 1000 };
    const items = [{ name: 'ลาเต้เย็น', options: ['ใหญ่', 'หวานน้อย'] }];
    const text = textOf(sourceOf({ lines: [line] }, { items }));
    expect(text.slice(4, 7)).toEqual(['2 ลาเต้เย็น 150.00', 'ใหญ่, หวานน้อย', 'หน่วยละ 75.00']);
  });

  it('2 ของชั่งน้ำหนัก', () => {
    const items = [{ name: 'กล้วยน้ำว้า', sellBy: 'weight' as const, unitName: 'กก.' }];
    const text = textOf(sourceOf({ lines: [goods(35, 850)] }, { items }));
    expect(text.slice(4, 6)).toEqual(['0.85 กก. กล้วยน้ำว้า 29.75', 'กก.ละ 35.00']);
  });

  it('3 ส่วนลดรายการ และไม่มีราคาต่อหน่วยเมื่อมีชิ้นเดียว', () => {
    const line = { ...goods(1045), discount: { type: 'amount' as const, satang: 4500 } };
    const text = textOf(sourceOf({ lines: [line] }));
    expect(text.slice(4, 7)).toEqual(['1 สินค้าสมมติ 1,045.00', 'ส่วนลด −45.00', 'รวม 1,000.00']);
  });

  it('4 ส่วนลดท้ายบิล', () => {
    const source = sourceOf({
      lines: [goods(1065.75)],
      discount: { type: 'amount', satang: 6575 },
    });
    expect(textOf(source).slice(5, 8)).toEqual([
      'รวมรายการ 1,065.75',
      'ส่วนลดท้ายบิล −65.75',
      'รวม 1,000.00',
    ]);
  });

  it.each<[string, number, Paid[], string[]]>([
    ['5 เงินสดมีทอน', 270, [['cash', 270, 500]], ['เงินสด 500.00', 'เงินทอน 230.00']],
    [
      '6 สองวิธี',
      170,
      [
        ['transfer', 100],
        ['cash', 70, 100],
      ],
      ['จ่าย 2 วิธี', 'โอน 100.00', 'เงินสด 100.00', 'เงินทอน 30.00'],
    ],
    ['7 ยอด 0', 0, [], []],
    ['8 พร้อมเพย์อย่างเดียว', 1000, [['promptpay', 1000]], ['พร้อมเพย์ 1,000.00']],
    ['9 เงินสดพอดี', 270, [['cash', 270]], ['เงินสด 270.00']],
    [
      '10 โอนสองครั้ง',
      170,
      [
        ['transfer', 85],
        ['transfer', 85],
      ],
      ['โอน 85.00', 'โอน 85.00'],
    ],
  ])('%s', (_name, baht, payments, expected) => {
    expect(paidPart(sourceOf({ lines: [goods(baht)] }, { payments }))).toEqual(expected);
  });
});

describe('หัวใบเสร็จ', () => {
  it('แสดงเฉพาะช่องที่มีค่า และวันที่เป็น พ.ศ. ตามเวลาของร้าน', () => {
    const source = sourceOf({ lines: [goods(10)] });
    expect(textOf(source).slice(0, 4)).toEqual([
      'ร้านสมมติ',
      'ใบเสร็จรับเงิน',
      'R01A-000593 24/12/2569 17:34',
      'จุดคิดเงิน 01 โดย ฝน',
    ]);
    const taxProfile = { legalName: 'บริษัท สมมติ', taxId: '0000000000001', address: '1 ถ.สมมติ' };
    expect(textOf({ ...source, taxProfile }).slice(1, 4)).toEqual([
      'บริษัท สมมติ',
      '1 ถ.สมมติ',
      'เลขประจำตัวผู้เสียภาษี 0000000000001',
    ]);
  });

  it('ข้ามเที่ยงคืนและข้ามปีใช้วันของร้าน', () => {
    const source = sourceOf({ lines: [goods(10)] });
    source.order.soldAt = '2026-12-31T17:05:00Z';
    expect(textOf(source)[2]).toBe('R01A-000593 01/01/2570 00:05');
  });

  it('คนขายที่ถูกลบไม่แสดงชื่อ', () => {
    const source = { ...sourceOf({ lines: [goods(10)] }), staffName: null };
    expect(textOf(source)[3]).toBe('จุดคิดเงิน 01');
  });

  it('เลขคิวแสดงเฉพาะบิลที่มี', () => {
    const withQueue = sourceOf({ lines: [goods(10)] }, { queueNo: '97', channel: 'takeaway' });
    expect(textOf(withQueue).slice(4, 6)).toEqual(['คิว 97', 'กลับบ้าน']);
    expect(textOf(sourceOf({ lines: [goods(10)] })).join()).not.toContain('คิว ');
  });
});

it('ยอดบนใบบวกกันได้จริงในบิลสุ่ม และไม่มีคำว่าใบกำกับภาษีหรือ VAT', () => {
  const random = createRandom(20261225);
  const satang = (text = '0.00') => Number(text.replace('−', '-').replace(/[,.]/g, ''));
  for (let round = 0; round < 3000; round += 1) {
    const source = sourceOf(randomBillInput(random));
    const lines = composeReceipt(source);
    let items = 0;
    const amounts = new Map<string, number>();
    for (const line of lines) {
      if (line.style === 'rule') continue;
      if (line.style === 'item' || line.style === 'detail') items += satang(line.value);
      if (line.style === 'amount' || line.style === 'total') {
        amounts.set(line.text, satang(line.value));
      }
    }
    const total = amounts.get('รวม');
    const serviceCharge = `ค่าบริการ ${source.order.serviceChargeBp / 100}%`;
    expect(total).toBe(source.order.totalSatang);
    expect(amounts.get('รวมรายการ') ?? total).toBe(items);
    expect(items + (amounts.get('ส่วนลดท้ายบิล') ?? 0) + (amounts.get(serviceCharge) ?? 0)).toBe(
      total,
    );
    expect(receiptText(lines).join()).not.toMatch(/ใบกำกับภาษี|VAT/);
  }
});

it('ไม่จัดหน้าใบกำกับภาษีเป็นใบเสร็จ', () => {
  const source = sourceOf({ lines: [goods(10)] });
  source.order.document.docType = 'tax_abbreviated';
  expect(() => composeReceipt(source)).toThrow(RangeError);
});

it('บิลทดสอบไม่มีเลขบิล ข้อมูลผู้เสียภาษี และคำที่ทำให้ใช้เป็นหลักฐานได้', () => {
  const source: ReceiptSource = {
    ...sourceOf(
      { lines: [goods(65)], vatRateBp: 700 },
      { items: [{ name: 'ลาเต้เย็น' }], payments: [['cash', 65, 100]] },
    ),
    taxProfile: { legalName: 'บริษัทสมมติ', taxId: '0000000000001', address: '99/9 ถนนสมมติ' },
    isPractice: true,
  };
  expect(textOf(source)).toEqual([
    'ร้านสมมติ',
    'บิลทดสอบ',
    'ไม่ใช่หลักฐานรับเงิน',
    '24/12/2569 17:34 โดย ฝน',
    '1 ลาเต้เย็น 65.00',
    'รวม 65.00',
    'เงินสด 100.00',
    'เงินทอน 35.00',
  ]);
});

it('บิลของโต๊ะบอกชื่อโต๊ะแทนเลขคิว', () => {
  const lines = [
    { unitPriceSatang: 1000, qtyMilli: 1000, modifiersSatang: 0, taxCategory: 'vat' as const },
  ];
  const text = receiptText(
    composeReceipt(sourceOf({ lines }, { channel: 'dine_in', table: { id, name: '5' } })),
  );
  expect(text).toContain('โต๊ะ 5');
  expect(text).not.toContain('คิว');
});
