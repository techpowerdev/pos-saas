import type { CatalogCategory, CatalogModifierGroup } from '@pos/core';
import { Button, Dialog, formatBaht, formatQuantity } from '../platform/index.ts';
import styles from './catalog.module.css';
import { differentFields, type FormValues } from './draft.ts';

export type ConflictRow = {
  key: string;
  label: string;
  /** `null` คือผู้ใช้ไม่ได้แก้ */
  mine: string | null;
  latest: string;
};

const LABELS: Record<keyof FormValues, string> = {
  name: 'ชื่อสินค้า',
  categoryId: 'หมวด',
  sku: 'รหัสสินค้า',
  priceSatang: 'ราคาขาย',
  costSatang: 'ต้นทุน',
  sellBy: 'วิธีขาย',
  unitName: 'หน่วย',
  taxCategory: 'VAT',
  trackStock: 'ตัดสต๊อก',
  lowStockMilli: 'เตือนเมื่อเหลือไม่เกิน',
  barcodes: 'บาร์โค้ด',
  modifierGroupIds: 'ตัวเลือก',
};

type Names = {
  categories: readonly CatalogCategory[];
  modifierGroups: readonly CatalogModifierGroup[];
};

/** ช่องของสินค้าที่ของคุณต่างจากค่าล่าสุด `base` เป็น `null` คือสินค้าใหม่ ซึ่งทุกช่องเป็นของผู้ใช้ */
export function productConflicts(
  base: FormValues | null,
  mine: FormValues,
  latest: FormValues,
  names: Names,
): ConflictRow[] {
  const edited = base && new Set(differentFields(base, mine));
  const groupName = (id: string) =>
    names.modifierGroups.find((group) => group.id === id)?.name ?? 'กลุ่มที่เลิกใช้แล้ว';
  const textOf = (values: FormValues, field: keyof FormValues): string => {
    switch (field) {
      case 'categoryId':
        if (values.categoryId === null) return 'ไม่มีหมวด';
        return names.categories.find(({ id }) => id === values.categoryId)?.name ?? 'หมวดอื่น';
      case 'priceSatang':
        return formatBaht(values.priceSatang);
      case 'costSatang':
        return values.costSatang === null ? 'ไม่ได้ใส่' : formatBaht(values.costSatang);
      case 'sellBy':
        return values.sellBy === 'weight' ? 'ตามน้ำหนัก' : 'เป็นชิ้น';
      case 'taxCategory':
        return values.taxCategory === 'vat' ? 'มี VAT' : 'ยกเว้น';
      case 'trackStock':
        return values.trackStock ? 'ตัด' : 'ไม่ตัด';
      case 'lowStockMilli':
        return values.lowStockMilli === null ? 'ไม่เตือน' : formatQuantity(values.lowStockMilli);
      case 'barcodes':
        return values.barcodes.join(', ') || 'ไม่มี';
      case 'modifierGroupIds':
        return values.modifierGroupIds.map(groupName).join(', ') || 'ไม่มี';
      default:
        return values[field] ?? 'ไม่มี';
    }
  };

  return differentFields(mine, latest).map((field) => ({
    key: field,
    label: LABELS[field],
    mine: edited && !edited.has(field) ? null : textOf(mine, field),
    latest: textOf(latest, field),
  }));
}

type ConflictDialogProps = {
  title: string;
  rows: readonly ConflictRow[];
  onKeep: () => void;
  onDiscard: () => void;
};

/** เทียบค่าทีละช่องก่อนให้บันทึกทับ */
export function ConflictDialog({ title, rows, onKeep, onDiscard }: ConflictDialogProps) {
  return (
    // ปิดหน้าต่างเท่ากับกลับไปตรวจ เพราะไม่ทิ้งค่าที่กรอก
    <Dialog title={title} onClose={onKeep}>
      <p>ค่าที่คุณกรอกยังไม่ถูกบันทึกและยังอยู่ครบ ช่องที่ต่างจากค่าล่าสุดมีดังนี้</p>
      <table className={styles.compare}>
        <thead>
          <tr>
            <th scope="col">ช่อง</th>
            <th scope="col">ของคุณ</th>
            <th scope="col">ค่าล่าสุด</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, mine, latest }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td data-untouched={mine === null ? '' : undefined}>{mine ?? 'ไม่ได้แก้'}</td>
              <td>{latest}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={styles.hint}>ช่องอื่นที่คุณไม่ได้แก้ จะใช้ค่าล่าสุดให้เอง</p>
      <Button variant="next" onClick={onKeep}>
        กลับไปตรวจแล้วบันทึก
      </Button>
      <Button onClick={onDiscard}>ทิ้งที่แก้ ใช้ค่าล่าสุด</Button>
    </Dialog>
  );
}
