// สร้างไว้ครั้งเดียว เพราะการสร้างใหม่ทุกแถวของบิลทำให้แตะแล้วช้า
const wholeBaht = new Intl.NumberFormat('en-US');

/** ยอดเงินบนจอ มีทศนิยม 2 ตำแหน่งเสมอ เช่น 1,234.50 */
export function formatBaht(satang: number): string {
  const size = Math.abs(satang);
  const baht = wholeBaht.format(Math.trunc(size / 100));
  return `${satang < 0 ? '\u2212' : ''}${baht}.${String(size % 100).padStart(2, '0')}`;
}

/** ราคาสินค้า ไม่แสดงทศนิยมถ้าเต็มบาท เช่น 65 */
export const formatPrice = (satang: number) => formatBaht(satang).replace(/\.00$/, '');

const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });

/** จำนวนของ เช่น 1,200 หรือ 0.85 ใช้เครื่องหมายลบตัวเต็มเพื่อให้อ่านออกในข้อความ */
export const formatQuantity = (milli: number) =>
  quantity.format(milli / 1000).replace('-', '\u2212');

const dateFormat = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });

/** วันที่ตามปฏิทินแบบ 2027-01-23 เป็น "23 ม.ค. 2570" ไม่มีเวลาจึงไม่แปลงเขตเวลา */
export const dateText = (date: string) => dateFormat.format(new Date(`${date}T00:00:00Z`));
