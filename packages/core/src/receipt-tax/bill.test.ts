import { describe, expect, it } from 'vitest';
import { type BillInput, type BillLineInput, calculateBill } from './bill.ts';
import { createRandom, randomBillInput } from './random-bill.test-helper.ts';

const line = (baht: number, more: Partial<BillLineInput> = {}): BillLineInput => ({
  unitPriceSatang: Math.round(baht * 100),
  modifiersSatang: 0,
  qtyMilli: 1000,
  taxCategory: 'vat',
  ...more,
});
const amount = (baht: number) => ({ type: 'amount', satang: baht * 100 }) as const;
const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe('ตัวอย่างใน spec', () => {
  const vatRateBp = 700;
  // [ชื่อ, บิล, สุทธิ, ยอดที่มี VAT, ยกเว้น, VAT] หน่วยสตางค์
  const examples: [string, BillInput, number, number, number, number][] = [
    [
      'ร้านไม่จด VAT',
      { vatRateBp: null, lines: [line(50, { modifiersSatang: 1000, qtyMilli: 2000 })] },
      12000,
      0,
      0,
      0,
    ],
    ['สินค้า 107', { vatRateBp, lines: [line(107)] }, 10700, 10700, 0, 700],
    [
      'สินค้ายกเว้นปนและลดท้ายบิล',
      { vatRateBp, discount: amount(10), lines: [line(100), line(50, { taxCategory: 'exempt' })] },
      14000,
      9333,
      4667,
      611,
    ],
    [
      'ค่าบริการ 10%',
      { vatRateBp, serviceChargeBp: 1000, lines: [line(250), line(45, { qtyMilli: 3000 })] },
      42350,
      42350,
      0,
      2771,
    ],
    [
      'เศษจากการเฉลี่ยส่วนลด',
      { vatRateBp, discount: amount(10), lines: [line(33), line(33), line(33)] },
      8900,
      8900,
      0,
      582,
    ],
    ['สินค้า 100', { vatRateBp, lines: [line(100)] }, 10000, 10000, 0, 654],
    ['สินค้า 180', { vatRateBp, lines: [line(180)] }, 18000, 18000, 0, 1178],
    ['สินค้าชั่ง', { vatRateBp, lines: [line(89.99, { qtyMilli: 335 })] }, 3015, 3015, 0, 197],
    ['ลดเกินราคา', { vatRateBp, lines: [line(50, { discount: amount(99) })] }, 0, 0, 0, 0],
  ];

  it.each(examples)('%s', (_name, input, total, vatable, exempt, vat) => {
    expect(calculateBill(input)).toMatchObject({
      totalSatang: total,
      vatableGrossSatang: vatable,
      exemptSatang: exempt,
      vatSatang: vat,
    });
  });

  it('เศษส่วนลดให้รายการบนก่อนเมื่อเศษเท่ากัน', () => {
    const bill = calculateBill({
      vatRateBp,
      discount: amount(10),
      lines: [line(33), line(33), line(33)],
    });
    expect(bill.lines.map((item) => item.netSatang)).toEqual([2966, 2967, 2967]);
  });
});

describe('ส่วนลดและอัตรา', () => {
  it('ส่วนลดเปอร์เซ็นต์ปัดครึ่งสตางค์ขึ้น', () => {
    const discount = { type: 'percent', bp: 1500 } as const;
    // 15% ของ 0.30 บาทคือ 4.5 สตางค์
    const bill = calculateBill({ vatRateBp: null, discount, lines: [line(0.3)] });
    expect(bill.billDiscountSatang).toBe(5);
    const lineBill = calculateBill({ vatRateBp: null, lines: [line(0.3, { discount })] });
    expect(lineBill.lines[0]?.lineDiscountSatang).toBe(5);
    expect(lineBill.billDiscountSatang).toBe(0);
  });

  it('ส่วนลดท้ายบิลเกินยอดถูกลดเหลือเท่ายอด', () => {
    const bill = calculateBill({ vatRateBp: 700, discount: amount(500), lines: [line(100)] });
    expect(bill).toMatchObject({ billDiscountSatang: 10000, totalSatang: 0, vatSatang: 0 });
  });

  it('เศษให้รายการที่มีเศษมากที่สุดก่อน แม้อยู่ล่าง', () => {
    // ลด 1 สตางค์จาก 10 และ 90 สตางค์ ส่วนแบ่งคือ 0.1 และ 0.9
    const bill = calculateBill({
      vatRateBp: null,
      discount: { type: 'amount', satang: 1 },
      lines: [line(0.1), line(0.9)],
    });
    expect(bill.lines.map((item) => item.billDiscountSatang)).toEqual([0, 1]);
  });

  it('เฉลี่ยค่าบริการตามยอดหลังส่วนลดท้ายบิล', () => {
    const bill = calculateBill({
      vatRateBp: 700,
      serviceChargeBp: 1000,
      discount: { type: 'amount', satang: 7 },
      lines: [line(1), line(1)],
    });
    expect(bill.lines.map((item) => item.serviceChargeSatang)).toEqual([9, 10]);
  });

  it('รวมราคาตัวเลือกก่อนคูณจำนวนที่เป็นเศษ แล้วปัดครั้งเดียว', () => {
    const lines = [line(10, { modifiersSatang: 333, qtyMilli: 1500 })];
    expect(calculateBill({ vatRateBp: null, lines }).totalSatang).toBe(2000);
  });

  it('VAT ตามอัตราที่ส่งมา ไม่ใช่ 7% เสมอ', () => {
    expect(calculateBill({ vatRateBp: 1000, lines: [line(110)] }).vatSatang).toBe(1000);
    expect(calculateBill({ vatRateBp: 0, lines: [line(110)] })).toMatchObject({
      vatableGrossSatang: 11000,
      vatSatang: 0,
    });
  });

  it('บิลใหญ่ที่ผลคูณเกิน number ยังตรงทุกสตางค์', () => {
    // ค่าที่คาดคิดแยกด้วยจำนวนเต็มไม่จำกัดขนาด ถ้าคูณด้วย number เศษ 1 สตางค์จะไปผิดรายการ
    const bill = calculateBill({
      vatRateBp: 700,
      discount: { type: 'amount', satang: 9_814_669_216 },
      lines: [5_515_258_267, 9_820_845_547, 9_171_726_571].map((unitPriceSatang) =>
        line(0, { unitPriceSatang }),
      ),
    });
    expect(bill.lines.map((item) => item.billDiscountSatang)).toEqual([
      2_208_699_615, 3_932_961_382, 3_673_008_219,
    ]);
  });
});

describe('ข้อมูลที่คิดเงินไม่ได้', () => {
  it.each([
    ['ไม่มีรายการ', { lines: [] }, 'no_lines'],
    ['ราคาติดลบ', { lines: [line(-1)] }, 'invalid_amount'],
    ['ราคามีทศนิยม', { lines: [{ ...line(1), unitPriceSatang: 0.5 }] }, 'invalid_amount'],
    ['ราคาไม่ใช่ตัวเลข', { lines: [line(Number.NaN)] }, 'invalid_amount'],
    ['จำนวน 0', { lines: [line(1, { qtyMilli: 0 })] }, 'invalid_quantity'],
    ['จำนวนติดลบ', { lines: [line(1, { qtyMilli: -1000 })] }, 'invalid_quantity'],
    ['ส่วนลดติดลบ', { lines: [line(1)], discount: amount(-1) }, 'invalid_amount'],
    ['ราคาตัวเลือกติดลบ', { lines: [line(1, { modifiersSatang: -1 })] }, 'invalid_amount'],
    ['ค่าบริการติดลบ', { lines: [line(1)], serviceChargeBp: -1 }, 'invalid_rate'],
    ['ค่าบริการเกิน 30%', { lines: [line(1)], serviceChargeBp: 3001 }, 'invalid_rate'],
    [
      'หมวดภาษีที่ไม่รู้จัก',
      { lines: [line(1, { taxCategory: 'VAT' as never })] },
      'invalid_tax_category',
    ],
    ['อัตราติดลบ', { lines: [line(1)], vatRateBp: -1 }, 'invalid_rate'],
    [
      'ยอดใหญ่เกินเก็บได้',
      { lines: [line(1, { unitPriceSatang: Number.MAX_SAFE_INTEGER, qtyMilli: 2000 })] },
      'amount_too_large',
    ],
  ])('%s', (_name, input, code) => {
    expect(() => calculateBill({ vatRateBp: 700, ...input })).toThrow(
      expect.objectContaining({ code }),
    );
  });
});

it('บิลสุ่ม 20,000 ใบ ผลรวมรายการเท่ากับหัวบิลและไม่ติดลบ', () => {
  const random = createRandom(1);
  for (let round = 0; round < 20_000; round += 1) {
    const input = randomBillInput(random);
    const bill = calculateBill(input);
    const total = (key: keyof (typeof bill.lines)[number]) =>
      sumOf(bill.lines.map((item) => Number(item[key])));
    const vatable = sumOf(
      bill.lines.filter((item) => item.taxCategory === 'vat').map((item) => item.netSatang),
    );
    const registered = bill.vatRateBp !== null;
    const correct =
      total('grossSatang') - total('lineDiscountSatang') === bill.itemsSatang &&
      total('billDiscountSatang') === bill.billDiscountSatang &&
      total('serviceChargeSatang') === bill.serviceChargeSatang &&
      total('netSatang') === bill.totalSatang &&
      bill.totalSatang === bill.itemsSatang - bill.billDiscountSatang + bill.serviceChargeSatang &&
      bill.vatableGrossSatang === (registered ? vatable : 0) &&
      bill.exemptSatang === (registered ? bill.totalSatang - vatable : 0) &&
      bill.vatSatang <= bill.vatableGrossSatang &&
      bill.lines.every(
        (item) =>
          Object.values(item).every((value) => typeof value === 'string' || value >= 0) &&
          item.netSatang ===
            item.grossSatang -
              item.lineDiscountSatang -
              item.billDiscountSatang +
              item.serviceChargeSatang,
      );
    if (!correct) expect.fail(`ยอดไม่ตรง: ${JSON.stringify({ input, bill })}`);
  }
});
