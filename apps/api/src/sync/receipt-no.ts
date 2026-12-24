/** เลขใบเสร็จตามที่พิมพ์ เช่น `R01A-000612` */
export const receiptNo = (prefix: string, docNo: number): string =>
  `${prefix}-${String(docNo).padStart(6, '0')}`;
