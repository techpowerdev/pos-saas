import type { CatalogProduct, StockKind } from '@pos/core';
import { formatQuantity } from '../platform/index.ts';

export const KIND_NAMES: Record<StockKind, string> = {
  receive: 'รับเข้า',
  waste: 'ของเสีย',
  own_use: 'ใช้เอง',
  count: 'นับใหม่',
};
const REASON_NAMES: Record<string, string> = {
  ...KIND_NAMES,
  opening: 'ยอดตั้งต้น',
  sale: 'ขาย',
  refund: 'คืนเงิน',
  adjust: 'ปรับยอด',
  transfer: 'โอน',
};

/** แอปรุ่นเก่าอาจเจอเหตุผลที่ไม่รู้จัก */
export const reasonName = (reason: string) =>
  Object.hasOwn(REASON_NAMES, reason) ? REASON_NAMES[reason] : 'เรื่องอื่น';

export const signed = (milli: number) => `${milli > 0 ? '+' : ''}${formatQuantity(milli)}`;

export const isLow = (
  { trackStock, lowStockMilli }: Pick<CatalogProduct, 'trackStock' | 'lowStockMilli'>,
  onHandMilli: number | null,
) => trackStock && lowStockMilli !== null && onHandMilli !== null && onHandMilli <= lowStockMilli;

const timeFormat = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
});
export const timeText = (iso: string) => timeFormat.format(new Date(iso));
