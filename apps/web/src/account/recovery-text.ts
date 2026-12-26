import type { OperatorRecovery, RecoveryNotice, RecoveryStatus } from '@pos/core';
import { momentText } from './membership-text.ts';

type Mine = NonNullable<RecoveryStatus['mine']>;

/** สถานะที่ผู้ขอเห็น */
export function requestText({ status, effectiveAt, newPhoneEnd }: Mine): {
  title: string;
  detail: string;
} {
  switch (status) {
    case 'review':
    case 'checked':
      return {
        title: 'รอทีมงานโทรหา',
        detail: `ทีมงานจะโทรไปเบอร์ลงท้าย ${newPhoneEnd} เพื่อนัดวิดีโอคอล เตรียมบัตรประชาชนไว้`,
      };
    case 'objected':
      return {
        title: 'มีคนคัดค้านคำขอนี้',
        detail: 'ทีมงานกำลังตรวจทั้งสองฝ่าย และจะโทรบอกผลที่เบอร์ใหม่ของคุณ',
      };
    case 'waiting':
      return {
        title: `รับร้านคืนได้หลัง ${momentText(effectiveAt ?? '')}`,
        detail: 'ตรวจผ่านแล้ว ช่วงนี้รอให้คนในร้านคัดค้านได้ ขายต่อได้ตามปกติ',
      };
    case 'ready':
      return { title: 'รับร้านคืนได้แล้ว', detail: `ร้านจะใช้เบอร์ลงท้าย ${newPhoneEnd}` };
    case 'rejected':
      return {
        title: 'ทีมงานไม่อนุมัติคำขอนี้',
        detail: 'ถ้าคิดว่าผิดพลาด เปิดคำขอใหม่ได้ และชื่อบนบัตรต้องตรงกับชื่อที่บันทึกไว้ในร้าน',
      };
  }
}

/** สิ่งที่คนในร้านเห็นเมื่อมีคำขอค้าง */
export function noticeText({ status, effectiveAt }: RecoveryNotice): string {
  if (status === 'objected') return 'มีการคัดค้านแล้ว ร้านไม่ย้ายจนกว่าทีมงานตัดสิน';
  if (status === 'ready') return 'ครบกำหนดแล้ว ร้านย้ายได้ทุกเมื่อ';
  return effectiveAt ? `มีผลได้ตั้งแต่ ${momentText(effectiveAt)}` : 'ทีมงานกำลังตรวจ ร้านยังไม่ย้าย';
}

const OPERATOR_TEXTS: Record<OperatorRecovery['status'], string> = {
  review: 'รอตรวจ',
  checked: 'ตรวจผ่านแล้ว รออนุมัติ',
  objected: 'มีคนคัดค้าน รอตัดสิน',
  waiting: 'อนุมัติแล้ว รอครบกำหนด',
  ready: 'ครบกำหนดแล้ว รอเจ้าของรับร้าน',
};
export const operatorStatusText = ({ status, shop }: OperatorRecovery) =>
  shop ? OPERATOR_TEXTS[status] : 'เครื่องหาย ยังไม่ได้เลือกร้าน';

/** เบอร์ไทยแบบที่กดโทรได้ */
export const dialText = (phone: string) => phone.replace(/^\+66/, '0');

export const groupedCode = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

const DAY_MS = 86_400_000;
/** เครื่องที่จับคู่ช่วงที่ร้านอาจอยู่กับคนอื่น คือตั้งแต่ 30 วันก่อนเปิดคำขอ (spec A7) */
export const needsCheck = (device: { enrolledAt: string } | null, openedAt: string) =>
  device !== null && Date.parse(device.enrolledAt) >= Date.parse(openedAt) - 30 * DAY_MS;
