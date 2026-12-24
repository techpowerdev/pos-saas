/** ราคาตัวเลือกรวมต่อหนึ่งหน่วยสินค้า คือค่า `modifiersSatang` ของรายการนั้น */
export const sumModifiers = (modifiers: readonly { priceSatang: number }[]): number =>
  modifiers.reduce((total, { priceSatang }) => total + priceSatang, 0);
