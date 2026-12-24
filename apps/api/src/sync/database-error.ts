import { DatabaseError } from '../platform/index.ts';
import { Rejected } from './handler.ts';

/** ฐานข้อมูลล่ม เต็ม ชนกัน หรือกำลังปิด ส่งใหม่แล้วอาจผ่าน จึงห้ามกักบิล */
const TRANSIENT_CLASSES = ['08', '40', '53', '55', '57', '58'];
/** กำลังสลับไปเครื่องสำรองที่อ่านได้อย่างเดียว */
const READ_ONLY = '25006';
/** ไม่มีสิทธิ์ ตาราง คอลัมน์ หรือฟังก์ชัน คือขึ้นรุ่นไม่ครบ ถ้ากัก บิลดีของทุกร้านจะโดนหมด */
const DEPLOY_ERRORS = ['42501', '42P01', '42703', '42883'];

/** ตารางที่ข้อจำกัดของแถวตรวจยอดเงิน */
const AMOUNT_TABLES = ['orders', 'order_items', 'payments'];

export function isTransient(error: unknown): boolean {
  if (!(error instanceof DatabaseError)) {
    // ข้อความของ pg เมื่อฐานข้อมูลไม่ตอบใน query_timeout ไม่มีรหัสให้ตรวจ
    return error instanceof Error && error.message === 'Query read timeout';
  }
  const code = error.code ?? '';
  return (
    code === READ_ONLY ||
    DEPLOY_ERRORS.includes(code) ||
    TRANSIENT_CLASSES.includes(code.slice(0, 2))
  );
}

/** แปลงข้อผิดพลาดของฐานข้อมูลเป็นสาเหตุที่กัก คืน null ถ้าไม่ใช่ความผิดของเนื้อหางาน */
export function toRejected(error: unknown): Rejected | null {
  if (error instanceof Rejected) return error;
  if (!(error instanceof DatabaseError)) return null;
  const { code = '', constraint = null, table } = error;
  if (code === '23503') return new Rejected('missing_reference', constraint);
  if (code === '23505') return new Rejected('already_exists', constraint);
  if (code === '23514') {
    // trigger ที่ตรวจยอดรวมไม่บอกชื่อตาราง
    const isAmount = table === undefined || AMOUNT_TABLES.includes(table);
    return new Rejected(isAmount ? 'amount_mismatch' : 'invalid_payload', constraint);
  }
  if (code === '23502' || code.startsWith('22')) return new Rejected('invalid_payload', constraint);
  return null;
}
