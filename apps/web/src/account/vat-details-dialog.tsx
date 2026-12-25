import { type ShopTaxProfile, updateVatDetailsSchema, type VatDetailsUpdate } from '@pos/core';
import { type ReactNode, useState } from 'react';
import { Button, Dialog, Notice, TextField } from '../platform/index.ts';
import styles from './account.module.css';
import { FirstStepForm, Form, fieldErrors } from './screen.tsx';
import { TaxIdField } from './tax-id-field.tsx';

const FIELDS = ['legalName', 'taxId', 'address'] as const;
type Field = (typeof FIELDS)[number];

const LABELS: Record<Field, string> = {
  legalName: 'ชื่อผู้เสียภาษี',
  taxId: 'เลขผู้เสียภาษี',
  address: 'ที่อยู่',
};
const WARNINGS: Record<Field, ReactNode> = {
  legalName: 'ถ้าเปลี่ยนชื่อจริง ต้องแจ้งสรรพากรภายใน 15 วันหลังเปลี่ยน',
  taxId: (
    <>
      <strong>แก้เลขเฉพาะเมื่อพิมพ์ผิด</strong> ถ้าเปลี่ยนเจ้าของ หรือเปลี่ยนจากบุคคลเป็นบริษัท อย่าแก้ที่นี่
      ให้สมัครร้านใหม่ด้วยเบอร์อื่น
    </>
  ),
  address: (
    <>
      <strong>ถ้าย้ายร้าน ให้บันทึกในวันที่ย้าย</strong> และต้องแจ้งสรรพากรก่อนย้ายอย่างน้อย 15 วัน
    </>
  ),
};

type VatDetailsDialogProps = {
  profile: ShopTaxProfile;
  busy: boolean;
  error: string | null;
  /** เฉพาะช่องที่แก้ */
  onSubmit: (change: VatDetailsUpdate) => void;
  onClose: () => void;
};

/** แก้ข้อมูลของร้านที่จด VAT แล้ว เริ่มใช้ทันที (spec C9) */
export function VatDetailsDialog({
  profile,
  busy,
  error,
  onSubmit,
  onClose,
}: VatDetailsDialogProps) {
  /** จำไว้ตอนเปิด ข้อมูลอาจถูกโหลดใหม่ระหว่างที่กรอกอยู่ */
  const [before] = useState<Record<Field, string>>({
    legalName: profile.legalName ?? '',
    taxId: profile.taxId ?? '',
    address: profile.address ?? '',
  });
  const [values, setValues] = useState(before);
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** ผ่านการตรวจแล้ว รอเจ้าของเทียบกับของเดิม */
  const [checked, setChecked] = useState<VatDetailsUpdate | null>(null);

  const text = (name: Field) => ({
    value: values[name],
    error: errors[name],
    onChange: ({ target }: { target: { value: string } }) =>
      setValues((now) => ({ ...now, [name]: target.value })),
  });
  const check = (): boolean => {
    const result = updateVatDetailsSchema.safeParse(values);
    setErrors(fieldErrors(result));
    if (!result.data) return false;
    const { data } = result;
    const changed = FIELDS.filter((name) => data[name] !== before[name]);
    if (changed.length === 0) {
      onClose();
      return false;
    }
    setChecked(Object.fromEntries(changed.map((name) => [name, data[name]])));
    return true;
  };

  if (checked) {
    const changed = FIELDS.filter((name) => name in checked);
    return (
      <Dialog title="ตรวจก่อนบันทึก" onClose={onClose}>
        <Form submit="บันทึก" busy={busy} error={error} onSubmit={() => onSubmit(checked)}>
          {changed.map((name) => (
            <div key={name} className={styles.longText}>
              <h3>{LABELS[name]}</h3>
              <p className={styles.detail}>เดิม</p>
              <p>{before[name]}</p>
              <p className={styles.detail}>ใหม่</p>
              <strong>{checked[name]}</strong>
            </div>
          ))}
          {changed.map((name) => (
            <Notice key={name}>{WARNINGS[name]}</Notice>
          ))}
          <p>บิลใหม่ใช้ข้อมูลใหม่ทันที บิลที่ปิดไปแล้วไม่เปลี่ยน</p>
          <p className={styles.detail}>เครื่องที่ไม่มีเน็ตจะใช้ข้อมูลเดิมจนกว่าจะต่อเน็ต</p>
        </Form>
        <Button disabled={busy} onClick={() => setChecked(null)}>
          กลับไปแก้
        </Button>
      </Dialog>
    );
  }
  return (
    <Dialog title="แก้ข้อมูลผู้เสียภาษี" onClose={onClose}>
      <FirstStepForm onNext={check}>
        <p className={styles.detail}>ใส่ให้ตรงกับใบทะเบียน ภ.พ.20</p>
        <TextField label="ชื่อผู้เสียภาษี" {...text('legalName')} />
        <TaxIdField hint="แก้เฉพาะเมื่อพิมพ์ผิด" {...text('taxId')} />
        <TextField label="ที่อยู่ตามใบทะเบียน" {...text('address')} />
      </FirstStepForm>
    </Dialog>
  );
}
