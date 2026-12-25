/** ชื่อวิธีรับเงินบนจอและบนใบเสร็จ */
export const METHOD_NAMES = {
  cash: 'เงินสด',
  promptpay: 'พร้อมเพย์',
  transfer: 'โอน',
  card: 'บัตร',
} as const;

/** `null` คือขายหน้าร้านแบบไม่ใช้เลขคิว จึงไม่ต้องบอก */
export const CHANNEL_NAMES = {
  counter: null,
  takeaway: 'กลับบ้าน',
  dine_in: 'กินที่ร้าน',
  delivery: 'ส่งถึงบ้าน',
} as const;
