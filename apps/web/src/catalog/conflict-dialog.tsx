import type { CatalogCategory } from '@pos/core';
import { Button, Dialog, formatBaht } from '../platform/index.ts';
import styles from './catalog.module.css';
import { differentFields, type FormValues } from './draft.ts';

type ConflictDialogProps = {
  /** ค่าตอนเริ่มแก้ `null` คือสินค้าใหม่ ซึ่งทุกช่องเป็นของผู้ใช้ */
  base: FormValues | null;
  mine: FormValues;
  latest: FormValues;
  categories: readonly CatalogCategory[];
  onKeep: () => void;
  onDiscard: () => void;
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
  barcodes: 'บาร์โค้ด',
};

/** เทียบค่าทีละช่องก่อนให้บันทึกทับ */
export function ConflictDialog(props: ConflictDialogProps) {
  const { base, mine, latest, categories, onKeep, onDiscard } = props;
  const edited = base && new Set(differentFields(base, mine));
  const textOf = (values: FormValues, field: keyof FormValues): string => {
    switch (field) {
      case 'categoryId':
        if (values.categoryId === null) return 'ไม่มีหมวด';
        return categories.find(({ id }) => id === values.categoryId)?.name ?? 'หมวดอื่น';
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
      case 'barcodes':
        return values.barcodes.join(', ') || 'ไม่มี';
      default:
        return values[field] ?? 'ไม่มี';
    }
  };

  return (
    // ปิดหน้าต่างเท่ากับกลับไปตรวจ เพราะไม่ทิ้งค่าที่กรอก
    <Dialog title="มีคนแก้สินค้านี้ก่อนคุณบันทึก" onClose={onKeep}>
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
          {differentFields(mine, latest).map((field) => (
            <tr key={field}>
              <th scope="row">{LABELS[field]}</th>
              <td data-untouched={edited && !edited.has(field) ? '' : undefined}>
                {edited && !edited.has(field) ? 'ไม่ได้แก้' : textOf(mine, field)}
              </td>
              <td>{textOf(latest, field)}</td>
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
