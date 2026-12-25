import { formatBaht } from '@pos/core';

export { formatBaht, formatQuantity } from '@pos/core';

/** ราคาสินค้า ไม่แสดงทศนิยมถ้าเต็มบาท เช่น 65 */
export const formatPrice = (satang: number) => formatBaht(satang).replace(/\.00$/, '');

const dateFormat = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });

/** วันที่ตามปฏิทินแบบ 2027-01-23 เป็น "23 ม.ค. 2570" ไม่มีเวลาจึงไม่แปลงเขตเวลา */
export const dateText = (date: string) => dateFormat.format(new Date(`${date}T00:00:00Z`));
