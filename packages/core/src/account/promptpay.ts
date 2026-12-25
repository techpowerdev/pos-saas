import { z } from 'zod';
import { fromJsonNames, textLine } from '../platform/index.ts';
import { isThaiTaxId } from './contract.ts';

/** รับเลขที่มีขีดหรือเว้นวรรค แล้วคืนเป็นเบอร์มือถือ 10 หลักหรือเลข 13 หลัก */
export const promptpayIdSchema = z
  .string()
  .transform((text) => text.replace(/[\s().-]/g, '').replace(/^\+66/, '0'))
  .refine(
    (id) => /^0[689][0-9]{8}$/.test(id) || isThaiTaxId(id),
    'ใส่เบอร์มือถือ 10 หลัก หรือเลข 13 หลักที่ผูกพร้อมเพย์ให้ถูกต้อง',
  );

export const promptpaySchema = z.strictObject({
  id: promptpayIdSchema,
  accountName: textLine(120, 'กรุณาใส่ชื่อบัญชี', 'ชื่อยาวเกินไป'),
});

/** `null` คือร้านยังไม่ใช้พร้อมเพย์ ใช้ทั้งคำขอและคำตอบ */
export const shopPromptpaySchema = z.strictObject({ promptpay: promptpaySchema.nullable() });

export type Promptpay = z.infer<typeof promptpaySchema>;
export type ShopPromptpay = z.infer<typeof shopPromptpaySchema>;

/** อ่านจากช่อง `settings` ของร้าน ค่าที่ใช้ไม่ได้ถือว่ายังไม่ตั้ง ดีกว่าสร้าง QR ที่เงินไปผิดบัญชี */
export function readPromptpay(settings: unknown): Promptpay | null {
  const { success, data } = z
    .object({ promptpay: promptpaySchema })
    .safeParse(fromJsonNames(settings));
  return success ? data.promptpay : null;
}
