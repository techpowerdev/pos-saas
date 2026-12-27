const format = new Intl.DateTimeFormat('th-TH', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
});

/** เช่น "พฤหัส 24 ธ.ค. 2569 เวลา 08:02 น." มีปีเสมอ ปีที่ผิดจึงเห็นได้ */
export function saleTimeText(time: number): string {
  const parts = Object.fromEntries(
    format.formatToParts(time).map(({ type, value }) => [type, value]),
  );
  const { weekday, day, month, year, hour, minute } = parts;
  return `${weekday} ${day} ${month} ${year} เวลา ${hour}:${minute} น.`;
}

/** ต่อท้ายว่ายังไม่ได้บันทึกอะไร เมื่อหน้าถามเวลาขึ้นคั่น */
export const TIME_CHANGED_TEXT = 'นาฬิกาของเครื่องเพิ่งเปลี่ยน แอปต้องรู้เวลาก่อน แล้วกดอีกครั้ง';

const THAI_OFFSET_MS = 7 * 3_600_000;

/** ค่าของช่องวันที่และช่องเวลา ใช้เวลาไทยแม้เครื่องตั้งเขตเวลาอื่น */
export function toTimeInputs(time: number): { date: string; time: string } {
  const text = new Date(time + THAI_OFFSET_MS).toISOString();
  return { date: text.slice(0, 10), time: text.slice(11, 16) };
}

/** `null` คือยังใส่ไม่ครบ */
export function fromTimeInputs(date: string, time: string): number | null {
  const at = Date.parse(`${date}T${time}Z`) - THAI_OFFSET_MS;
  return Number.isNaN(at) ? null : at;
}
