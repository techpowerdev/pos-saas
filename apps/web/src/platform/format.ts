// สร้างไว้ครั้งเดียว เพราะการสร้างใหม่ทุกแถวของบิลทำให้แตะแล้วช้า
const wholeBaht = new Intl.NumberFormat('en-US');

/** ยอดเงินบนจอ มีทศนิยม 2 ตำแหน่งเสมอ เช่น 1,234.50 */
export function formatBaht(satang: number): string {
  const baht = wholeBaht.format(Math.trunc(satang / 100));
  return `${baht}.${String(satang % 100).padStart(2, '0')}`;
}

/** ราคาสินค้า ไม่แสดงทศนิยมถ้าเต็มบาท เช่น 65 */
export const formatPrice = (satang: number) => formatBaht(satang).replace(/\.00$/, '');
