import {
  allocate,
  assertInteger,
  assertRate,
  FULL_RATE_BP,
  multiplyDivide,
  sum,
} from './integer.ts';
import { MoneyError } from './money-error.ts';

/** รุ่นของสูตรในไฟล์นี้ ถ้าแก้แล้วผลเปลี่ยน ต้องเพิ่มรุ่นและเก็บสูตรเก่าไว้ตรวจบิลที่ส่งช้า */
export const CALC_VERSION = 1;

export type TaxCategory = 'vat' | 'exempt';

/** เปอร์เซ็นต์ใช้หน่วย 1/10000 เช่น 15% คือ 1500 */
export type Discount = { type: 'amount'; satang: number } | { type: 'percent'; bp: number };

export type BillLineInput = {
  /** ราคาต่อหน่วย รวม VAT แล้ว */
  unitPriceSatang: number;
  modifiersSatang: number;
  /** จำนวนในหน่วย 1/1000 เช่น 1 ชิ้นคือ 1000 */
  qtyMilli: number;
  taxCategory: TaxCategory;
  discount?: Discount;
};

export type BillInput = {
  lines: readonly BillLineInput[];
  discount?: Discount;
  serviceChargeBp?: number;
  /** ได้จาก findVatRate ค่า null คือร้านไม่จด VAT */
  vatRateBp: number | null;
};

export type BillLine = {
  unitPriceSatang: number;
  modifiersSatang: number;
  qtyMilli: number;
  taxCategory: TaxCategory;
  grossSatang: number;
  lineDiscountSatang: number;
  /** ส่วนลดท้ายบิลที่เฉลี่ยมา */
  billDiscountSatang: number;
  /** ค่าบริการที่เฉลี่ยมา */
  serviceChargeSatang: number;
  netSatang: number;
};

export type Bill = {
  calcVersion: number;
  vatRateBp: number | null;
  serviceChargeBp: number;
  /** ยอดหลังส่วนลดรายการ ก่อนส่วนลดท้ายบิล */
  itemsSatang: number;
  billDiscountSatang: number;
  serviceChargeSatang: number;
  totalSatang: number;
  /** ยอดที่มี VAT รวม VAT แล้ว ร้านไม่จด VAT เป็น 0 ทั้งสามช่อง */
  vatableGrossSatang: number;
  exemptSatang: number;
  vatSatang: number;
  lines: BillLine[];
};

export type TaxTotals = Pick<Bill, 'vatableGrossSatang' | 'exemptSatang' | 'vatSatang'>;

function discountSatang(discount: Discount | undefined, base: number, field: string): number {
  if (!discount) return 0;
  if (discount.type === 'amount') {
    assertInteger(discount.satang, 0, 'invalid_amount', field);
    return Math.min(discount.satang, base);
  }
  assertInteger(discount.bp, 0, 'invalid_rate', field);
  return Math.min(multiplyDivide(base, discount.bp, FULL_RATE_BP), base);
}

/** ค่าบริการของยอดหลังหักส่วนลดทั้งหมด */
export const serviceChargeOf = (
  { itemsSatang, billDiscountSatang }: Pick<Bill, 'itemsSatang' | 'billDiscountSatang'>,
  serviceChargeBp: number,
): number => multiplyDivide(itemsSatang - billDiscountSatang, serviceChargeBp, FULL_RATE_BP);

/** VAT ที่รวมอยู่ในยอด `null` คือร้านไม่จด VAT */
export const vatInGross = (grossSatang: number, vatRateBp: number | null): number =>
  vatRateBp === null ? 0 : multiplyDivide(grossSatang, vatRateBp, FULL_RATE_BP + vatRateBp);

/** ถอด VAT ครั้งเดียวจากยอดรวมของรายการที่มี VAT ใช้ร่วมกันทั้งบิลและยอดคืนเงิน */
export function taxTotals(
  lines: readonly Pick<BillLine, 'netSatang' | 'taxCategory'>[],
  vatRateBp: number | null,
): TaxTotals {
  if (vatRateBp === null) return { vatableGrossSatang: 0, exemptSatang: 0, vatSatang: 0 };
  const netOf = (category: TaxCategory) =>
    sum(lines.filter((line) => line.taxCategory === category).map((line) => line.netSatang));
  const vatableGrossSatang = netOf('vat');
  return {
    vatableGrossSatang,
    exemptSatang: netOf('exempt'),
    vatSatang: vatInGross(vatableGrossSatang, vatRateBp),
  };
}

export function calculateBill(input: BillInput): Bill {
  const { vatRateBp, serviceChargeBp = 0 } = input;
  if (input.lines.length === 0) throw new MoneyError('no_lines', 'lines');
  if (vatRateBp !== null) assertRate(vatRateBp, 'vatRateBp');
  assertRate(serviceChargeBp, 'serviceChargeBp');

  const items = input.lines.map((line, index) => {
    const field = `lines.${index}`;
    const { unitPriceSatang, modifiersSatang, qtyMilli, taxCategory } = line;
    assertInteger(unitPriceSatang, 0, 'invalid_amount', `${field}.unitPriceSatang`);
    assertInteger(modifiersSatang, 0, 'invalid_amount', `${field}.modifiersSatang`);
    assertInteger(qtyMilli, 1, 'invalid_quantity', `${field}.qtyMilli`);
    // ค่าจาก JSON อาจไม่ตรงชนิดที่ประกาศ ถ้าปล่อยผ่าน ยอดนี้จะหายจากทั้งฝั่ง VAT และยกเว้น
    if (taxCategory !== 'vat' && taxCategory !== 'exempt') {
      throw new MoneyError('invalid_tax_category', `${field}.taxCategory`);
    }
    const grossSatang = multiplyDivide(sum([unitPriceSatang, modifiersSatang]), qtyMilli, 1000);
    const lineDiscountSatang = discountSatang(line.discount, grossSatang, `${field}.discount`);
    return {
      unitPriceSatang,
      modifiersSatang,
      qtyMilli,
      taxCategory,
      grossSatang,
      lineDiscountSatang,
      afterLineDiscount: grossSatang - lineDiscountSatang,
    };
  });

  const itemAmounts = items.map((item) => item.afterLineDiscount);
  const itemsSatang = sum(itemAmounts);
  const billDiscountSatang = discountSatang(input.discount, itemsSatang, 'discount');
  const discountShares = allocate(billDiscountSatang, itemAmounts);

  const discounted = itemAmounts.map((amount, index) => amount - (discountShares[index] ?? 0));
  const afterDiscount = itemsSatang - billDiscountSatang;
  const serviceChargeSatang = serviceChargeOf({ itemsSatang, billDiscountSatang }, serviceChargeBp);
  const serviceShares = allocate(serviceChargeSatang, discounted);

  const lines = items.map(({ afterLineDiscount, ...item }, index): BillLine => {
    const billDiscount = discountShares[index] ?? 0;
    const serviceCharge = serviceShares[index] ?? 0;
    return {
      ...item,
      billDiscountSatang: billDiscount,
      serviceChargeSatang: serviceCharge,
      netSatang: sum([afterLineDiscount - billDiscount, serviceCharge]),
    };
  });

  return {
    calcVersion: CALC_VERSION,
    vatRateBp,
    serviceChargeBp,
    itemsSatang,
    billDiscountSatang,
    serviceChargeSatang,
    totalSatang: sum([afterDiscount, serviceChargeSatang]),
    ...taxTotals(lines, vatRateBp),
    lines,
  };
}
