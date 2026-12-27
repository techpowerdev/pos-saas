import { receiptNoSchema, type ServerBill, serverBillSchema } from '@pos/core';
import { fetchJson } from '../platform/index.ts';
import { timeRequest } from './sale-clock.ts';

/** รอนานกว่านี้ถือว่าไม่มีเน็ต ลูกค้ากำลังยืนรอ */
const TIMEOUT_MS = 5000;

/** `missing` คือเซิร์ฟเวอร์ยังไม่มีบิลนี้ `failed` คือถามไม่ได้ */
export type BillLookup = { name: 'found'; bill: ServerBill } | { name: 'missing' | 'failed' };

/** เลขเต็มบนใบเสร็จ `null` คือยังพิมพ์ไม่ครบหรือไม่ใช่เลขบิล */
export const fullReceiptNo = (text: string): string | null =>
  receiptNoSchema.safeParse(text).data ?? null;

/** บิลล่าสุดตามที่เซิร์ฟเวอร์รู้ ไม่โยนข้อผิดพลาด */
export async function lookUpBill(documentNo: string): Promise<BillLookup> {
  const noteTime = timeRequest();
  try {
    const { ok, result } = await fetchJson(
      'GET',
      `/v1/orders?document_no=${encodeURIComponent(documentNo)}`,
      { timeoutMs: TIMEOUT_MS },
    );
    if (ok) {
      const bill = serverBillSchema.parse(result);
      noteTime(bill.serverTime);
      return { name: 'found', bill };
    }
    const isMissing = (result as { code?: unknown } | null)?.code === 'bill_not_found';
    return { name: isMissing ? 'missing' : 'failed' };
  } catch {
    return { name: 'failed' };
  }
}
