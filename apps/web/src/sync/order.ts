import {
  businessDate,
  calculateBill,
  findTaxProfile,
  findVatRate,
  MoneyError,
  type OrderCreate,
  type PullResponse,
  paymentTotals,
  tableServiceCharge,
  usesQueue,
} from '@pos/core';
import type { Cart, CartPayment, CartTable, IssuedDocument } from './database.ts';
import type { NamedDocument } from './document-number.ts';
import { LocalError } from './local-error.ts';

/** สิ่งที่คนขายเห็นตอนกดปิดบิล รหัสและเวลากำหนดครั้งเดียว สั่งซ้ำแล้วจึงได้บิลเดิม */
export type Checkout = {
  opId: string;
  orderId: string;
  documentId: string;
  /** แบบ ISO 8601 */
  soldAt: string;
  staffId: string;
  cart: Cart;
  /** โต๊ะของบิลนี้ ไม่มีคือบิลหน้าร้าน */
  table?: CartTable;
  payments: readonly CartPayment[];
  /** ยอดที่จอแสดง */
  totalSatang: number;
  /** มีค่าเฉพาะบิลที่ลดเกินเพดานและเจ้าของอนุมัติแล้ว */
  discountApprovedBy: string | null;
};

type OrderContext = Pick<PullResponse['context'], 'vatRates'> & {
  shop: PullResponse['shops'][number];
  taxProfiles: PullResponse['taxProfiles'];
  shiftId: string;
  queueNo: string | null;
  document: IssuedDocument;
  /** ใช้กับแถวที่ค้างจากแอปรุ่นก่อนเท่านั้น สินค้าที่เลิกขายแล้วถือว่าไม่ตัดสต๊อก */
  tracksStock: (productId: string) => boolean;
};

/** ไม่เดาอัตรา ถ้าไม่รู้ของวันที่ขายให้หยุด */
function taxOf({ soldAt }: Checkout, { shop, taxProfiles, vatRates }: OrderContext) {
  try {
    const day = { soldAt: new Date(soldAt), timeZone: shop.timezone, taxProfiles };
    return { taxProfileId: findTaxProfile(day).id, vatRateBp: findVatRate({ ...day, vatRates }) };
  } catch (error) {
    if (error instanceof MoneyError) throw new LocalError('no_tax_info', { cause: error });
    throw error;
  }
}

/** เนื้อหาของงาน `order.create` คิดยอดใหม่จากบิล แล้วต้องเท่ากับยอดที่จอแสดงและยอดที่รับ */
export function buildOrder(checkout: Checkout, context: OrderContext): OrderCreate & NamedDocument {
  const { cart, table, payments, soldAt } = checkout;
  const { shop, shiftId, queueNo, document } = context;
  const { taxProfileId, vatRateBp } = taxOf(checkout, context);
  const rule = {
    rateBp: table?.serviceChargeBp ?? 0,
    isWaived: table?.isServiceChargeWaived === true,
    vatRateBp,
  };
  const { status, rateBp, serviceChargeBp } = tableServiceCharge(rule, cart.lines);
  const { lines: amounts, ...totals } = calculateBill({
    lines: cart.lines,
    vatRateBp,
    serviceChargeBp,
    ...(cart.discount && { discount: cart.discount }),
  });
  const { remainingSatang } = paymentTotals(totals.totalSatang, payments);
  if (totals.totalSatang !== checkout.totalSatang || remainingSatang !== 0) {
    throw new LocalError('amount_changed');
  }
  const counterChannel = usesQueue(shop) ? cart.channel : 'counter';
  return {
    ...totals,
    shiftId,
    staffId: checkout.staffId,
    channel: table ? 'dine_in' : counterChannel,
    queueNo,
    soldAt,
    businessDate: businessDate({
      at: new Date(soldAt),
      timeZone: shop.timezone,
      dayCutover: shop.dayCutover,
    }),
    note: null,
    discountApprovedBy: checkout.discountApprovedBy,
    lines: cart.lines.flatMap((line, index) => {
      const amount = amounts[index];
      if (!amount) return [];
      return {
        ...amount,
        productId: line.productId,
        name: line.name,
        sellBy: line.sellBy,
        unitName: line.unitName,
        modifiers: (line.modifiers ?? []).map(({ name, priceSatang }) => ({ name, priceSatang })),
        trackStock: line.trackStock ?? context.tracksStock(line.productId),
      };
    }),
    payments: payments.map(({ method, amountSatang, tenderedSatang, paidAt }) => ({
      method,
      amountSatang,
      tenderedSatang,
      confirmedBy: 'staff',
      externalRef: null,
      paidAt,
    })),
    document: {
      id: checkout.documentId,
      seriesId: document.seriesId,
      docNo: document.docNo,
      docType: 'receipt',
      taxProfileId,
      shopName: shop.name,
      rdMachineCode: null,
      issuedAt: soldAt,
    },
    ...(table && { table: { id: table.tableId, name: table.tableName } }),
    // เจ้าของเห็นในประวัติว่าใครไม่คิดค่าบริการ
    ...(status === 'waived' && { waivedServiceChargeBp: rateBp }),
  };
}
