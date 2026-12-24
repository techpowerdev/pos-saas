export const roleNames = { owner: 'เจ้าของ', cashier: 'คนขาย' };

const timeFormat = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Bangkok',
});
const clockFormat = new Intl.DateTimeFormat('th-TH', {
  timeStyle: 'short',
  timeZone: 'Asia/Bangkok',
});

export const clockText = (iso: string) => clockFormat.format(new Date(iso));

/** ระบบบันทึกเวลาติดต่อทุก 5 นาที จึงไม่บอกละเอียดกว่านั้น */
export function lastSeenText(iso: string | null, now = Date.now()): string {
  if (!iso) return 'ยังไม่เคยติดต่อ';
  const minutes = (now - Date.parse(iso)) / 60_000;
  return minutes < 6 ? 'ใช้งานอยู่' : `ติดต่อล่าสุด ${timeFormat.format(new Date(iso))}`;
}

export const pendingText = (count: number) =>
  count > 0 ? `แจ้งว่ามีบิลรอส่ง ${count} บิล` : 'ไม่มีบิลที่แจ้งว่ารอส่ง';
