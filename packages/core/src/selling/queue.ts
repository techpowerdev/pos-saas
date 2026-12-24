type Shop = { businessType: string; modules: Record<string, unknown> };

/** ร้านนี้ใช้เลขคิวและเลือกกินที่ร้านหรือกลับบ้านหรือไม่ ร้านที่ยังไม่เคยตั้งดูจากประเภทร้าน */
export const usesQueue = ({ businessType, modules }: Shop): boolean =>
  typeof modules.queue === 'boolean' ? modules.queue : businessType === 'cafe';

/** จุดคิดเงิน 01 ได้เลขล้วน จุดอื่นนำหน้าด้วยเลขจุด สองจุดในร้านจึงไม่เรียกเลขเดียวกัน (ADR B3-01) */
export function formatQueueNo(registerCode: string, number: number): string {
  const register = Number(registerCode);
  return register === 1 ? String(number) : `${register}-${number}`;
}
