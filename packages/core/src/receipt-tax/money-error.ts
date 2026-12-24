export type MoneyErrorCode =
  | 'no_lines'
  | 'invalid_amount'
  | 'invalid_quantity'
  | 'invalid_rate'
  | 'invalid_tax_category'
  | 'invalid_date'
  | 'invalid_time_zone'
  | 'amount_too_large'
  | 'vat_rate_missing'
  | 'tax_profile_missing'
  | 'tax_profile_conflict'
  | 'unknown_calc_version'
  | 'no_refund_lines'
  | 'unknown_line'
  | 'duplicate_line'
  | 'refund_exceeds_remaining';

/** ข้อมูลที่ให้มาคิดเงินไม่ได้ ผู้เรียกใช้ `code` เลือกข้อความที่แสดงบนจอ */
export class MoneyError extends Error {
  override readonly name = 'MoneyError';
  readonly code: MoneyErrorCode;
  readonly field: string;

  constructor(code: MoneyErrorCode, field: string) {
    super(`${code}: ${field}`);
    this.code = code;
    this.field = field;
  }
}
