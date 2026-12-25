import type { Membership } from '@pos/core';
import { dateText } from '../platform/index.ts';

const momentFormat = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Bangkok',
});

export const momentText = (iso: string) => momentFormat.format(new Date(iso));

export const PLAN_NAMES = { month: '1 เดือน', year: '1 ปี' };
const METHOD_NAMES: Record<string, string> = { transfer: 'โอน', cash: 'เงินสด', free: 'เพิ่มวันฟรี' };

export function paymentText({ plan, method }: { plan: string; method: string }): string {
  const name = METHOD_NAMES[method] ?? method;
  return plan === 'month' || plan === 'year' ? `${name} ${PLAN_NAMES[plan]}` : name;
}

/** สถานะค่าสมาชิกที่ทั้งร้านและทีมงานเห็น */
export function entitlementText(entitlement: Membership['entitlement']): {
  title: string;
  detail: string;
  isEnded: boolean;
} {
  if (!entitlement) return { title: 'ยังไม่เริ่มนับวัน', detail: 'ใช้ได้ไม่จำกัด', isEnded: false };
  const { plan, paidUntil, status, daysLeft, lastSaleDate } = entitlement;
  if (status === 'active') {
    return {
      title: `${plan === 'trial' ? 'ทดลองใช้ได้ถึง' : 'ใช้ได้ถึง'} ${dateText(paidUntil)}`,
      detail: daysLeft === 0 ? 'วันนี้เป็นวันสุดท้าย' : `เหลืออีก ${daysLeft} วัน`,
      isEnded: false,
    };
  }
  return {
    title: `หมดอายุเมื่อ ${dateText(paidUntil)}`,
    detail:
      status === 'grace'
        ? `ขายต่อได้ถึง ${dateText(lastSaleDate)}`
        : `ครบช่วงขายต่อเมื่อ ${dateText(lastSaleDate)}`,
    isEnded: true,
  };
}

const THAI_OFFSET_MS = 7 * 3_600_000;

/** ค่าของช่องวันเวลา ใช้เวลาไทยเสมอ แม้เครื่องตั้งเขตเวลาอื่น */
export const toTimeInput = (time: number) =>
  new Date(time + THAI_OFFSET_MS).toISOString().slice(0, 16);

/** `null` คือยังใส่ไม่ครบ */
export function fromTimeInput(text: string): string | null {
  const time = Date.parse(`${text}Z`) - THAI_OFFSET_MS;
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}
