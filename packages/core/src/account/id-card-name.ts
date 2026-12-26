import { z } from 'zod';
import { textLine } from '../platform/index.ts';

/** คำที่ยาวกว่าอยู่ก่อน "นางสาว" จึงไม่ถูกตัดเป็น "สาว" */
const TITLE =
  /^(?:นางสาว|น\.\s?ส\.|นาย|นาง|เด็กชาย|เด็กหญิง|ด\.\s?ช\.|ด\.\s?ญ\.|(?:mr|mrs|miss|ms)(?:\.\s*|\s+))\s*/u;

/** ตัวอักษรไทยที่พิมพ์ต่างลำดับหรือต่างรหัสแต่เห็นเหมือนกันบนจอ ต้องเทียบได้ตรงกัน */
const tidy = (name: string) =>
  name
    .normalize('NFC')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    // เ สองตัวเป็น แ
    .replace(/\u0e40\u0e40/g, '\u0e41')
    // วรรณยุกต์อยู่หลังสระบนและนิคหิต แต่อยู่หน้าสระอำ
    .replace(/([\u0e48-\u0e4b])([\u0e31\u0e34-\u0e37\u0e47\u0e4d])/g, '$2$1')
    .replace(/\u0e4d([\u0e48-\u0e4b]?)\u0e32/g, '$1\u0e33')
    .replace(/\u0e33([\u0e48-\u0e4b])/g, '$1\u0e33')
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
