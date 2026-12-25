import { type FormEvent, useId, useState } from 'react';
import { Button, Dialog, SelectField, TextField } from '../platform/index.ts';
import styles from './catalog.module.css';
import type { ImportField } from './import-columns.ts';
import { parseVat, type RowErrors, type RowText } from './import-rows.ts';

export const fieldLabels = (vatRegistered: boolean): Record<ImportField, string> => ({
  name: 'ชื่อสินค้า',
  price: vatRegistered ? 'ราคาขาย (รวม VAT)' : 'ราคาขาย',
  barcode: 'บาร์โค้ด',
  category: 'หมวด',
  stock: 'คงเหลือ',
  cost: 'ต้นทุน',
  unit: 'หน่วย',
  sku: 'รหัสสินค้า',
  vat: 'VAT',
});

const VAT_OPTIONS = [
  { value: 'vat', label: 'มี VAT' },
  { value: 'exempt', label: 'ยกเว้น VAT' },
];
const AMOUNTS = new Set<ImportField>(['price', 'cost', 'stock']);

type ImportRowDialogProps = {
  row: { number: number; text: RowText };
  fields: readonly ImportField[];
  labels: Record<ImportField, string>;
  /** ชื่อหมวดที่แนะนำ พิมพ์ชื่อใหม่ได้ */
  categories: readonly string[];
  check: (text: RowText) => RowErrors;
  onSave: (text: RowText) => void;
  onSkip: () => void;
  onClose: () => void;
};

export function ImportRowDialog(props: ImportRowDialogProps) {
  const { row, fields, labels, check } = props;
  const [text, setText] = useState(row.text);
  const [errors, setErrors] = useState(() => check(row.text));
  const categoryList = useId();
  const set = (field: ImportField, value: string) => setText((now) => ({ ...now, [field]: value }));

  const save = () => {
    const found = check(text);
    setErrors(found);
    if (Object.keys(found).length === 0) props.onSave(text);
  };

  return (
    <Dialog title={`แก้แถว ${row.number}`} onClose={props.onClose}>
      <form
        className={styles.form}
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          save();
        }}
      >
        {fields.map((field) =>
          field === 'vat' ? (
            <SelectField
              key={field}
              label={labels.vat}
              options={VAT_OPTIONS}
              value={parseVat(text.vat) ?? ''}
              error={errors.vat}
              onChange={(value) => set('vat', value)}
            />
          ) : (
            <TextField
              key={field}
              label={labels[field]}
              autoComplete="off"
              inputMode={AMOUNTS.has(field) ? 'decimal' : undefined}
              suffix={field === 'price' || field === 'cost' ? 'บาท' : ''}
              list={field === 'category' ? categoryList : undefined}
              hint={field === 'barcode' ? 'หลายเลขให้คั่นด้วยจุลภาค' : undefined}
              value={text[field]}
              error={errors[field]}
              onChange={(event) => set(field, event.target.value)}
            />
          ),
        )}
        <datalist id={categoryList}>
          {props.categories.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Button type="submit" variant="next">
          ใช้ค่านี้
        </Button>
        <Button onClick={props.onSkip}>ไม่นำเข้าแถวนี้</Button>
      </form>
    </Dialog>
  );
}
