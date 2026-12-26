import { z } from 'zod';
import { textLine } from '../platform/index.ts';

/** คำที่ยาวกว่าอยู่ก่อน "นางสาว" จึงไม่ถูกตัดเป็น "สาว" */
const TITLE =
  /^(?:นางสาว|น\.\s?ส\.|นาย|นาง|เด็กชาย|เด็กหญิง|ด\.\s?ช\.|ด\.\s?ญ\.|(?:mr|mrs|miss|ms)(?:\.\s*|\s+))\s*/u;

const tidy = (name: string) =>
  name
    .normalize('NFC')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();

/** ชื่อต้องตรงทุกตัว ยกเว้นคำนำหน้า ช่องว่างซ้ำ และตัวพิมพ์ใหญ่เล็ก */
export function isSameIdCardName(a: string, b: string): boolean {
  // ชื่อจริงอาจขึ้นต้นเหมือนคำนำหน้า เช่น "นางฟ้า" จึงเทียบทั้งแบบตัดและไม่ตัด
  const forms = (name: string) => {
    const text = tidy(name);
    return [text, text.replace(TITLE, '')].filter(Boolean);
  };
  const others = forms(b);
  return forms(a).some((form) => others.includes(form));
}

export const idCardNameSchema = textLine(200, 'กรุณาใส่ชื่อ-นามสกุลตามบัตรประชาชน', 'ชื่อยาวเกินไป').refine(
  (name) => tidy(name).replace(TITLE, '').includes(' '),
  'ใส่ทั้งชื่อและนามสกุล เว้นวรรคตรงกลาง',
);

/** `null` คือยังไม่เคยบันทึก */
export const ownerIdCardNameSchema = z.object({ name: z.string().nullable() });
export const updateIdCardNameSchema = z.strictObject({ name: idCardNameSchema });

export type OwnerIdCardName = z.infer<typeof ownerIdCardNameSchema>;
