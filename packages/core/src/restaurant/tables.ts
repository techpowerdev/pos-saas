import { z } from 'zod';
import { textLine } from '../platform/index.ts';

/** เครื่องขายรับเฉพาะ UUID ที่ถูกรูปแบบ รหัสที่แอปสร้างจึงต้องตรวจแบบเดียวกัน */
const id = z.uuid();
const rev = z.int().nonnegative();

/** เครื่องขายวัดความเร็วไว้ที่ 100 โต๊ะ เผื่อไว้สองเท่า */
export const MAX_TABLES = 200;

const tableName = textLine(40, 'กรุณาใส่ชื่อโต๊ะ', 'ชื่อโต๊ะยาวเกินไป');
/** `null` คือไม่แบ่งโซน */
const zone = textLine(40, 'กรุณาใส่ชื่อโซน', 'ชื่อโซนยาวเกินไป').nullable();

const isUnique = (values: readonly string[]) => new Set(values).size === values.length;

/** แอปสร้างรหัสเอง การส่งซ้ำจึงได้โต๊ะชุดเดิม */
export const createTablesSchema = z.strictObject({
  tables: z
    .array(z.strictObject({ id, name: tableName, zone }))
    .min(1, 'ใส่อย่างน้อย 1 โต๊ะ')
    .max(MAX_TABLES, `มีโต๊ะได้ไม่เกิน ${MAX_TABLES} โต๊ะ`)
    .refine((tables) => isUnique(tables.map((table) => table.id.toLowerCase())), 'มีรหัสโต๊ะซ้ำ')
    .refine((tables) => isUnique(tables.map(({ name }) => name)), 'มีชื่อโต๊ะซ้ำ'),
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
