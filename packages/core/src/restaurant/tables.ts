import { z } from 'zod';
import { nameKey } from '../catalog/index.ts';
import { textLine } from '../platform/index.ts';

/** เครื่องขายรับเฉพาะ UUID ที่ถูกรูปแบบ รหัสที่แอปสร้างจึงต้องตรวจแบบเดียวกัน */
const id = z.uuid();
const rev = z.int().nonnegative();

/** เครื่องขายวัดความเร็วไว้ที่ 100 โต๊ะ เผื่อไว้สองเท่า */
export const MAX_TABLES = 200;

const tableName = textLine(40, 'กรุณาใส่ชื่อโต๊ะ', 'ชื่อโต๊ะยาวเกินไป');
/** `null` คือไม่แบ่งโซน */
const zone = textLine(40, 'กรุณาใส่ชื่อโซน', 'ชื่อโซนยาวเกินไป').nullable();

/**
 * ชื่อที่คนอ่านแล้วเป็นโต๊ะเดียวกัน ไม่สนใจตัวพิมพ์ เว้นวรรค และอักขระที่มองไม่เห็น
 * เว้นวรรคระหว่างตัวเลขยังมีความหมาย "1 12" กับ "11 2" จึงเป็นคนละโต๊ะ
 */
export const tableNameKey = (name: string): string =>
  nameKey(name.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')).replace(
    /(\P{Nd}) | (?=\P{Nd})/gu,
    '$1',
  );

const isUnique = (values: readonly string[]) => new Set(values).size === values.length;

/** แอปสร้างรหัสเอง การส่งซ้ำจึงได้โต๊ะชุดเดิม */
export const createTablesSchema = z.strictObject({
  tables: z
    .array(z.strictObject({ id, name: tableName, zone }))
    .min(1, 'ใส่อย่างน้อย 1 โต๊ะ')
    .max(MAX_TABLES, `มีโต๊ะได้ไม่เกิน ${MAX_TABLES} โต๊ะ`)
    .refine((tables) => isUnique(tables.map((table) => table.id.toLowerCase())), 'มีรหัสโต๊ะซ้ำ')
    .refine((tables) => isUnique(tables.map(({ name }) => tableNameKey(name))), 'มีชื่อโต๊ะซ้ำ'),
});

/** `rev` คือค่าที่เห็นตอนเริ่มแก้ ถ้าไม่ตรงกับล่าสุดจะไม่บันทึก */
export const updateTableSchema = z.union([
  z.strictObject({ rev, archived: z.literal(true) }),
  z.strictObject({ rev, name: tableName, zone }),
]);

export const tableOrderSchema = z.strictObject({ ids: z.array(id).max(MAX_TABLES) });

export const diningTableSchema = z.object({
  id,
  rev,
  zone: z.string().nullable(),
  name: z.string(),
});
/** เรียงตามลำดับที่แสดง */
export const diningTableListSchema = z.object({ tables: z.array(diningTableSchema) });

/** ชื่อโต๊ะในประโยค ร้านที่ตั้งชื่อว่า "A1" ได้ "โต๊ะ A1" */
export const tableLabel = (name: string): string => (name.startsWith('โต๊ะ') ? name : `โต๊ะ ${name}`);

export type DiningTable = z.infer<typeof diningTableSchema>;
export type DiningTableList = z.infer<typeof diningTableListSchema>;
export type NewDiningTable = z.infer<typeof createTablesSchema>['tables'][number];

/** ร้านนี้ใช้โต๊ะหรือไม่ ทุกร้านปิดไว้จนกว่าเจ้าของจะเปิด */
export const usesTables = ({ modules }: { modules: Record<string, unknown> }): boolean =>
  modules.tables === true;

/**
 * อัตราค่าบริการที่เลือกได้ หน่วย 1/10000 ค่า 0 คือไม่คิด
 * เปอร์เซ็นต์เต็มทำให้บิลที่แยกรวมกันได้เท่าบิลเดียว เมื่อราคาเป็นบาทเต็ม (ADR R5-01)
 */
export const SERVICE_CHARGE_CHOICES_BP = [0, 300, 500, 700, 1000] as const;

/** ค่าบริการของบิลโต๊ะ ค่าที่ไม่รู้จักถือว่าไม่คิด ลูกค้าจึงไม่ถูกเก็บเกิน */
export const serviceChargeRate = ({ modules }: { modules: Record<string, unknown> }): number =>
  SERVICE_CHARGE_CHOICES_BP.find((bp) => bp === modules.service_charge_bp) ?? 0;

/** ชื่อบรรทัดค่าบริการที่ลูกค้าและร้านเห็น เช่น "ค่าบริการ 10%" */
export const serviceChargeLabel = (serviceChargeBp: number): string =>
  `ค่าบริการ ${serviceChargeBp / 100}%`;

/** สิ่งที่ใช้ตัดสินว่าบิลของโต๊ะคิดค่าบริการหรือไม่ */
export type ServiceChargeRule = {
  /** อัตราของร้านตอนเปิดหน้าคิดเงิน */
  rateBp: number;
  /** `null` คือร้านไม่จด VAT ถ้าไม่รู้ให้ถือว่าจด */
  vatRateBp: number | null | undefined;
  /** คนขายกด "ไม่คิด" */
  isWaived?: boolean;
};

/**
 * `exempt` คือร้านจด VAT มีสินค้ายกเว้นในบิล ยังไม่มีคำตอบว่าต้องแบ่งค่าบริการอย่างไร
 * จึงไม่คิดทั้งบิล (ADR R5-01) `rateBp` คืออัตราที่จะคิดถ้าไม่มีเหตุยกเว้น
 */
export type TableServiceCharge = {
  status: 'none' | 'charged' | 'waived' | 'exempt';
  rateBp: number;
  /** อัตราที่ใช้คิดบิล */
  serviceChargeBp: number;
};

export function tableServiceCharge(
  { rateBp, vatRateBp, isWaived = false }: ServiceChargeRule,
  lines: readonly { taxCategory: 'vat' | 'exempt' }[],
): TableServiceCharge {
  if (rateBp === 0) return { status: 'none', rateBp, serviceChargeBp: 0 };
  if (vatRateBp !== null && lines.some(({ taxCategory }) => taxCategory === 'exempt')) {
    return { status: 'exempt', rateBp, serviceChargeBp: 0 };
  }
  if (isWaived) return { status: 'waived', rateBp, serviceChargeBp: 0 };
  return { status: 'charged', rateBp, serviceChargeBp: rateBp };
}

/** เหตุผลที่เลือกได้เมื่อยกเลิกสิ่งที่สั่งเข้าโต๊ะแล้ว */
export const TICKET_CANCEL_REASONS = [
  'changed_mind',
  'wrong_order',
  'out_of_stock',
  'food_problem',
] as const;
export type TicketCancelReason = (typeof TICKET_CANCEL_REASONS)[number];

export const TICKET_CANCEL_NAMES: Record<TicketCancelReason, string> = {
  changed_mind: 'ลูกค้าเปลี่ยนใจ',
  wrong_order: 'สั่งผิด',
  out_of_stock: 'ของหมด',
  food_problem: 'อาหารมีปัญหา',
};
