import {
  findVatRate,
  MoneyError,
  type OrderCreate,
  sumModifiers,
  type TaxProfile,
  type VatRate,
  verifyBill,
} from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';
import { type ReceivedOperation, Rejected, type Sender } from './handler.ts';

const MAX_LISTED_FIELDS = 10;
const DAY_MS = 86_400_000;

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** ยอดทุกช่องตรงกับสูตรกลาง และเงินที่รับครบ */
export function requireAmounts(order: OrderCreate): void {
  const wrong = verifyBill(order);
  for (const [index, line] of order.lines.entries()) {
    if (sumModifiers(line.modifiers) !== line.modifiersSatang)
      wrong.push(`lines.${index}.modifiers`);
  }
  const paid = sum(order.payments.map((payment) => payment.amountSatang));
  if (paid !== order.totalSatang) wrong.push('payments');
  if (wrong.length > 0) {
    throw new Rejected('amount_mismatch', wrong.slice(0, MAX_LISTED_FIELDS).join(', '));
  }
}

/**
 * ทุกเลขมาพร้อมงานอย่างน้อยหนึ่งงาน และทั้งสองอย่างเริ่มที่ 1 เลขที่เครื่องออกเองจึงไม่เกินลำดับงาน (ADR A5-01)
 * ไม่กักเลขที่ข้าม เพราะเกิดได้เมื่อบิลก่อนหน้าถูกกัก
 */
export function requireDocument(
  { seq, waived }: Pick<ReceivedOperation, 'seq' | 'waived'>,
  document: { docNo: number; issuedAt: string },
  /** เวลาขายหรือเวลาคืน */
  at: string,
): void {
  if (document.docNo > seq && !waived.includes('wrong_document_no')) {
    throw new Rejected('wrong_document_no', 'document.docNo');
  }
  const gapMs = Math.abs(Date.parse(document.issuedAt) - Date.parse(at));
  if (gapMs > DAY_MS && !waived.includes('wrong_time')) {
    throw new Rejected('wrong_time', 'document.issuedAt');
  }
}

type Context = {
  branch_id: string;
  timezone: string;
  date_ok: boolean;
  /** ขายไม่ก่อนเปิดกะเกิน 1 วัน เผื่อร้านแก้นาฬิกากลางกะ และ null คือไม่มีกะนี้ */
  shift_time_ok: boolean | null;
  series_ok: boolean;
  approver_ok: boolean;
  /** null คือไม่มีแถวนี้ */
  document_vat_registered: boolean | null;
  tax_profiles: TaxProfile[];
  vat_rates: VatRate[];
};

/** ตรวจวัน กะ ชุดเลข และอัตรา VAT กับข้อมูลร้าน คืนสาขาของจุดคิดเงิน */
export async function requireContext(
  tx: ShopTransaction,
  sender: Sender,
  { payload: order, waived }: ReceivedOperation<OrderCreate>,
): Promise<string> {
  const { rows } = await tx.query<Context>(
    `SELECT r.branch_id, s.timezone,
       -- ร้านที่ปิดหลังเที่ยงคืนนับเป็นวันก่อนหน้าได้ แต่ไม่มีทางเป็นวันพรุ่งนี้
       ($4::timestamptz AT TIME ZONE s.timezone)::date - $3::date IN (0, 1) AS date_ok,
       (SELECT $4::timestamptz >= opened_at - interval '1 day' FROM pos.shifts
        WHERE shop_id = s.id AND id = $5 AND register_id = r.id) AS shift_time_ok,
       EXISTS (SELECT 1 FROM pos.doc_series
               WHERE shop_id = s.id AND id = $6 AND device_id = $7) AS series_ok,
       $8::uuid IS NULL OR EXISTS (SELECT 1 FROM pos.staff
               WHERE shop_id = s.id AND id = $8) AS approver_ok,
       (SELECT vat_registered FROM pos.shop_tax_profiles
        WHERE shop_id = s.id AND id = $9) AS document_vat_registered,
       (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'effectiveFrom', effective_from,
                 'vatRegistered', vat_registered,
                 'createdAt', created_at)), '[]')
        FROM pos.shop_tax_profiles WHERE shop_id = s.id) AS tax_profiles,
       (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'effectiveFrom', effective_from,
                 'rateBp', rate_bp)), '[]')
        FROM ref.vat_rates) AS vat_rates
     FROM pos.shops s JOIN pos.registers r ON r.shop_id = s.id AND r.id = $2
     WHERE s.id = $1`,
    [
      sender.shopId,
      sender.registerId,
      order.businessDate,
      order.soldAt,
      order.shiftId,
      order.document.seriesId,
      sender.deviceId,
      order.discountApprovedBy,
      order.document.taxProfileId,
    ],
  );
  const context = rows[0];
  if (!context) throw new Error('ไม่พบจุดคิดเงินของเครื่อง');
  const skipsTime = waived.includes('wrong_time');
  if (!context.date_ok && !skipsTime) throw new Rejected('wrong_time', 'businessDate');
  if (context.shift_time_ok === null) throw new Rejected('missing_reference', 'shiftId');
  if (!context.shift_time_ok && !skipsTime) throw new Rejected('wrong_time', 'shiftId');
  if (!context.series_ok) throw new Rejected('missing_reference', 'document.seriesId');
  if (!context.approver_ok) throw new Rejected('missing_reference', 'discountApprovedBy');
  if (context.document_vat_registered === null) {
    throw new Rejected('missing_reference', 'document.taxProfileId');
  }
  if (!waived.includes('vat_rate_mismatch')) requireVatRate(context, order);
  return context.branch_id;
}

function requireVatRate(context: Context, order: OrderCreate): void {
  let expected: number | null;
  try {
    expected = findVatRate({
      soldAt: new Date(order.soldAt),
      timeZone: context.timezone,
      taxProfiles: context.tax_profiles,
      vatRates: context.vat_rates,
    });
  } catch (error) {
    if (error instanceof MoneyError) throw new Rejected('vat_rate_mismatch', error.code);
    throw error;
  }
  if (expected !== order.vatRateBp) throw new Rejected('vat_rate_mismatch', 'vatRateBp');
  // เอกสารต้องตรงกับสถานะ VAT ของวันที่ขาย เพราะออกแล้วแก้ไม่ได้
  const registered = expected !== null;
  if (context.document_vat_registered !== registered) {
    throw new Rejected('vat_rate_mismatch', 'document.taxProfileId');
  }
  if (order.document.docType === 'tax_abbreviated' && !registered) {
    throw new Rejected('vat_rate_mismatch', 'document.docType');
  }
}
