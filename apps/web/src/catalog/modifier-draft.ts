import {
  type CatalogModifierGroup,
  MAX_MODIFIERS,
  type ModifierGroupValues,
  modifierGroupValuesSchema,
  parsePrice,
} from '@pos/core';
import { formatBaht, formatPrice } from '../platform/index.ts';
import type { ConflictRow } from './conflict-dialog.tsx';
import { PRICE_ERROR } from './draft.ts';

type Modifier = ModifierGroupValues['modifiers'][number];

export type ModifierDraft = {
  id: string;
  name: string;
  price: string;
  isAvailable: boolean;
  /** เพิ่งกดเพิ่มในหน้านี้ */
  isNew: boolean;
};
/** ข้อความในช่องกรอก */
export type GroupDraft = {
  name: string;
  required: boolean;
  maxSelect: number;
  /** ตัวที่หน้าขายเลือกไว้ให้ ใช้เมื่อต้องเลือกเท่านั้น */
  defaultId: string | null;
  modifiers: ModifierDraft[];
};

export const newModifier = (): ModifierDraft => ({
  id: crypto.randomUUID(),
  name: '',
  price: '',
  isAvailable: true,
  isNew: true,
});
export const newGroupDraft = (): GroupDraft => ({
  name: '',
  required: false,
  maxSelect: 1,
  defaultId: null,
  modifiers: [newModifier(), newModifier()],
});

export const groupValuesOf = (group: CatalogModifierGroup): ModifierGroupValues => ({
  name: group.name,
  minSelect: group.minSelect,
  maxSelect: group.maxSelect,
  modifiers: group.modifiers,
});

export const groupDraftOf = (group: ModifierGroupValues): GroupDraft => ({
  name: group.name,
  required: group.minSelect === 1,
  maxSelect: group.maxSelect,
  defaultId: group.modifiers.find(({ isDefault }) => isDefault)?.id ?? null,
  modifiers: group.modifiers.map(({ id, name, priceSatang, isAvailable }) => ({
    id,
    name,
    price: formatBaht(priceSatang),
    isAvailable,
    isNew: false,
  })),
});

const isBlank = ({ isNew, name, price }: ModifierDraft) =>
  isNew && name.trim() === '' && price.trim() === '';
/** ช่องใหม่ที่ยังไม่ได้กรอกไม่นับเป็นตัวเลือก ส่วนตัวที่บันทึกแล้วต้องกดเอาออกเอง */
export const filledModifiers = (draft: GroupDraft) =>
  draft.modifiers.filter((item) => !isBlank(item));
/** ค่าตั้งต้นที่ใช้จริง ถ้าตัวที่เลือกไว้ถูกเอาออกจะเป็นตัวแรก */
export function defaultIdOf(draft: GroupDraft): string | null {
  if (!draft.required) return null;
  const filled = filledModifiers(draft);
  return (filled.find(({ id }) => id === draft.defaultId) ?? filled[0])?.id ?? null;
}

export type GroupErrors = {
  name?: string;
  /** ทั้งรายการตัวเลือก */
  modifiers?: string;
  /** ตามรหัสตัวเลือก */
  names: Record<string, string>;
  prices: Record<string, string>;
};

export function checkGroup(
  draft: GroupDraft,
): { values: ModifierGroupValues; errors?: never } | { values?: never; errors: GroupErrors } {
  const filled = filledModifiers(draft);
  const defaultId = defaultIdOf(draft);
  const errors: GroupErrors = { names: {}, prices: {} };
  const modifiers = filled.map(({ id, name, price, isAvailable }) => {
    const priceSatang = price.trim() === '' ? 0 : parsePrice(price);
    if (priceSatang === null) errors.prices[id] = PRICE_ERROR;
    return { id, name, priceSatang: priceSatang ?? 0, isDefault: id === defaultId, isAvailable };
  });
  const result = modifierGroupValuesSchema.safeParse({
    name: draft.name,
    minSelect: draft.required ? 1 : 0,
    maxSelect: draft.maxSelect,
    modifiers,
  });
  for (const { path, message } of result.error?.issues ?? []) {
    const modifier = typeof path[1] === 'number' ? filled[path[1]] : undefined;
    if (modifier) errors.names[modifier.id] ??= message;
    else if (path[0] === 'name') errors.name ??= message;
    else errors.modifiers ??= message;
  }
  if (!result.success || Object.keys(errors.prices).length > 0) return { errors };
  return { values: result.data };
}

const comparable = ({ name, minSelect, maxSelect, modifiers }: ModifierGroupValues) =>
  JSON.stringify([name, minSelect, maxSelect, modifiers.map(comparableModifier)]);
const comparableModifier = (item: Modifier) => [
  item.id,
  item.name,
  item.priceSatang,
  item.isDefault,
  item.isAvailable,
];
export const isSameGroup = (a: ModifierGroupValues, b: ModifierGroupValues) =>
  comparable(a) === comparable(b);

/** ถ้าผู้ใช้ไม่ได้แก้ ใช้ค่าล่าสุด */
const pick = <T>(base: T, mine: T, latest: T): T => (mine === base ? latest : mine);

/**
 * ค่าล่าสุด ทับด้วยสิ่งที่ผู้ใช้แก้เอง ทีละช่องของแต่ละตัวเลือก
 * ตัวที่ฝ่ายหนึ่งเอาออกและอีกฝ่ายไม่ได้แก้จะหายไป ถ้าไม่มี `base` คือทั้งหมดเป็นของผู้ใช้
 */
export function mergeGroups(
  base: ModifierGroupValues | null,
  mine: ModifierGroupValues,
  latest: ModifierGroupValues,
): ModifierGroupValues {
  if (!base) return mine;
  const find = (group: ModifierGroupValues, id: string) =>
    group.modifiers.find((item) => item.id === id);
  const merge = (id: string): Modifier[] => {
    const [old, my, now] = [find(base, id), find(mine, id), find(latest, id)];
    if (!my) return old || !now ? [] : [now];
    if (!now) return old && !isEdited(old, my) ? [] : [my];
    if (!old) return [my];
    return [
      {
        id,
        name: pick(old.name, my.name, now.name),
        priceSatang: pick(old.priceSatang, my.priceSatang, now.priceSatang),
        isDefault: false,
        isAvailable: pick(old.isAvailable, my.isAvailable, now.isAvailable),
      },
    ];
  };
  const idsOf = (group: ModifierGroupValues) => group.modifiers.map(({ id }) => id);
  const kept = (group: ModifierGroupValues) => idsOf(group).filter((id) => find(base, id));
  const isReordered =
    kept(mine).join() !==
    idsOf(base)
      .filter((id) => find(mine, id))
      .join();
  const order = isReordered ? [mine, latest] : [latest, mine];
  const modifiers = [...new Set(order.flatMap(idsOf))].flatMap(merge);

  const minSelect = pick(base.minSelect, mine.minSelect, latest.minSelect);
  const defaultOf = (group: ModifierGroupValues) =>
    group.modifiers.find(({ isDefault }) => isDefault)?.id;
  const wanted = pick(defaultOf(base), defaultOf(mine), defaultOf(latest));
  const chosen =
    modifiers.find(({ id }) => id === wanted) ??
    modifiers.find(({ id }) => id === defaultOf(latest)) ??
    modifiers[0];
  return {
    name: pick(base.name, mine.name, latest.name),
    minSelect,
    maxSelect: pick(base.maxSelect, mine.maxSelect, latest.maxSelect),
    modifiers: modifiers.map((item) => ({
      ...item,
      isDefault: minSelect === 1 && item.id === chosen?.id,
    })),
  };
}

/** ค่าตั้งต้นเป็นเรื่องของทั้งกลุ่ม การย้ายไปตัวอื่นจึงไม่นับว่าแก้ตัวนี้ */
const isEdited = (old: Modifier, my: Modifier) =>
  old.name !== my.name || old.priceSatang !== my.priceSatang || old.isAvailable !== my.isAvailable;

const NONE = 'ไม่มี';
function describe(group: ModifierGroupValues): Map<string, { label: string; text: string }> {
  return new Map([
    ['name', { label: 'ชื่อกลุ่ม', text: group.name }],
    ['minSelect', { label: 'ต้องเลือก', text: group.minSelect === 1 ? 'ต้อง' : 'ไม่บังคับ' }],
    ['maxSelect', { label: 'จำนวนที่เลือกได้', text: maxText(group.maxSelect) }],
    [
      'default',
      {
        label: 'หน้าขายเลือกไว้ให้',
        text: group.modifiers.find(({ isDefault }) => isDefault)?.name ?? NONE,
      },
    ],
    ...group.modifiers.map(({ id, name, priceSatang, isAvailable }) => {
      const text = `${name} +${formatBaht(priceSatang)}${isAvailable ? '' : ' หมด'}`;
      return [id, { label: name, text }] as const;
    }),
    ['order', { label: 'ลำดับ', text: group.modifiers.map(({ name }) => name).join(', ') }],
  ]);
}

/** แถวที่ของคุณต่างจากค่าล่าสุด */
export function groupConflicts(
  base: ModifierGroupValues | null,
  mine: ModifierGroupValues,
  latest: ModifierGroupValues,
): ConflictRow[] {
  const [old, my, now] = [base && describe(base), describe(mine), describe(latest)];
  return [...new Set([...now.keys(), ...my.keys()])].flatMap((key) => {
    const mineText = my.get(key)?.text ?? NONE;
    const latestText = now.get(key)?.text ?? NONE;
    if (mineText === latestText) return [];
    return {
      key,
      label: (now.get(key) ?? my.get(key))?.label ?? '',
      mine: old && (old.get(key)?.text ?? NONE) === mineText ? null : mineText,
      latest: latestText,
    };
  });
}

const maxText = (maxSelect: number) =>
  maxSelect === 1 ? 'อย่างเดียว' : maxSelect === MAX_MODIFIERS ? 'หลายอย่าง' : `ไม่เกิน ${maxSelect}`;

/** สรุปกลุ่มในหนึ่งบรรทัด */
export function groupSummary({ minSelect, maxSelect, modifiers }: ModifierGroupValues) {
  const many = maxSelect > 1;
  const rule =
    minSelect === 1
      ? many
        ? 'ต้องเลือกอย่างน้อย 1 อย่าง'
        : 'ต้องเลือก 1 อย่าง'
      : many
        ? 'ไม่บังคับ เลือกได้หลายอย่าง'
        : 'ไม่บังคับ เลือกได้อย่างเดียว';
  const names = modifiers.map(({ name, priceSatang }) =>
    priceSatang > 0 ? `${name} +${formatPrice(priceSatang)}` : name,
  );
  return { rule, names: names.join(', ') };
}
