export type LocalErrorCode =
  | 'not_enrolled'
  | 'device_replaced'
  | 'enrollment_conflict'
  | 'operation_conflict'
  | 'no_doc_series'
  | 'no_shift'
  | 'no_tax_info'
  | 'amount_changed'
  | 'tab_replaced'
  | 'too_many_held_bills'
  | 'cart_has_payments'
  | 'bills_left'
  | 'ticket_changed'
  | 'ticket_full'
  | 'invalid_data'
  | 'wrong_shop'
  | 'wrong_device'
  | 'practice_elsewhere'
  | 'browser_outdated'
  | 'storage_full'
  | 'storage_failed';

/** ข้อผิดพลาดของข้อมูลในเครื่อง ข้อความไม่มีเนื้อหาบิลหรือข้อมูลร้าน */
export class LocalError extends Error {
  override name = 'LocalError';
  readonly code: LocalErrorCode;

  constructor(code: LocalErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.code = code;
  }
}

/** Dexie ห่อข้อผิดพลาดของเบราว์เซอร์ไว้หลายชั้น จึงต้องไล่ดูชั้นใน */
function hasName(error: unknown, name: string): boolean {
  for (let current = error; current instanceof Error || current instanceof DOMException; ) {
    if (current.name === name) return true;
    current = (current as { inner?: unknown }).inner as typeof current;
  }
  return false;
}

export async function withLocalErrors<T>(work: () => PromiseLike<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LocalError) throw error;
    const code = hasName(error, 'QuotaExceededError') ? 'storage_full' : 'storage_failed';
    throw new LocalError(code, { cause: error });
  }
}
