/** เลขเดียวกันอีกรูปแบบ กล้องและเครื่องสแกนบางรุ่นอ่าน UPC 12 หลักเป็น EAN 13 หลักที่เติม 0 ข้างหน้า */
export function otherBarcodeForm(code: string): string | null {
  if (/^\d{12}$/.test(code)) return `0${code}`;
  return /^0\d{12}$/.test(code) ? code.slice(1) : null;
}
