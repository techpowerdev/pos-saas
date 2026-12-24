/** 1,000,000 บาท กันการพิมพ์เลขเกินมา */
export const MAX_PRICE_SATANG = 100_000_000;

const PRICE_PATTERN = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{0,2}))?$/;

/**
 * แปลงราคาที่คนพิมพ์เป็นบาทให้เป็นสตางค์ คืน `null` เมื่ออ่านไม่ได้หรือเกินเพดาน
 * ต่อตัวเลขเป็นข้อความก่อนแปลง เพราะ 19.99 * 100 ได้ 1998.9999999999998
 */
export function parsePrice(text: string): number | null {
  const [, baht = '', fraction = ''] = PRICE_PATTERN.exec(text.trim()) ?? [];
  if (!baht) return null;
  const satang = Number(baht.replaceAll(',', '') + fraction.padEnd(2, '0'));
  return satang <= MAX_PRICE_SATANG ? satang : null;
}
