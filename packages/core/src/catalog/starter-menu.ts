/** กลุ่มตัวเลือกของเมนูตัวอย่าง ตัวแรกของกลุ่มที่ต้องเลือกเป็นค่าตั้งต้น */
export const STARTER_MODIFIER_GROUPS = {
  size: {
    name: 'ขนาด',
    minSelect: 1,
    options: [
      { name: 'ปกติ', priceSatang: 0 },
      { name: 'ใหญ่', priceSatang: 1000 },
    ],
  },
  sweetness: {
    name: 'ความหวาน',
    minSelect: 1,
    options: [
      { name: 'หวานปกติ', priceSatang: 0 },
      { name: 'หวานน้อย', priceSatang: 0 },
      { name: 'ไม่หวาน', priceSatang: 0 },
    ],
  },
  extra: {
    name: 'เพิ่มเติม',
    minSelect: 0,
    options: [{ name: 'เพิ่มช็อต', priceSatang: 1500 }],
  },
} as const;
export type StarterGroupKey = keyof typeof STARTER_MODIFIER_GROUPS;

export type StarterItem = {
  name: string;
  priceSatang: number;
  categoryName: string;
  groups: readonly StarterGroupKey[];
};

const category = (
  categoryName: string,
  groups: readonly StarterGroupKey[],
  items: readonly (readonly [name: string, priceSatang: number])[],
): StarterItem[] =>
  items.map(([name, priceSatang]) => ({ name, priceSatang, categoryName, groups }));

/** เมนูร้านกาแฟตัวอย่าง เจ้าของร้านแก้ชื่อและราคาก่อนบันทึก */
export const STARTER_MENU: readonly StarterItem[] = [
  ...category('กาแฟ', [], [['เอสเพรสโซ', 5000]]),
  ...category(
    'กาแฟ',
    ['size', 'sweetness', 'extra'],
    [
      ['อเมริกาโน่เย็น', 5500],
      ['ลาเต้เย็น', 6500],
      ['คาปูชิโน่เย็น', 6500],
      ['มอคค่าเย็น', 7000],
    ],
  ),
  ...category(
    'ชาและนม',
    ['size', 'sweetness'],
    [
      ['ชาไทยเย็น', 5000],
      ['ชาเขียวนมเย็น', 5500],
      ['โกโก้เย็น', 6000],
      ['นมสดเย็น', 4500],
    ],
  ),
  ...category(
    'ขนม',
    [],
    [
      ['ครัวซองต์', 6500],
      ['คุกกี้ช็อกโกแลต', 3500],
      ['บราวนี่', 4500],
    ],
  ),
];
