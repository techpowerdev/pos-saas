import { Notice, TextField } from '../platform/index.ts';

type TaxIdFieldProps = {
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  error?: string | undefined;
  isOptional?: boolean;
  hint?: string;
};

export const TaxIdField = ({ isOptional, ...rest }: TaxIdFieldProps) => (
  <TextField
    label={`เลขประจำตัวผู้เสียภาษี 13 หลัก${isOptional ? ' (ใส่ทีหลังได้)' : ''}`}
    hint="บุคคลธรรมดาใช้เลขบัตรประชาชน นิติบุคคลใช้เลขทะเบียน"
    inputMode="numeric"
    autoComplete="off"
    maxLength={20}
    {...rest}
  />
);

export const TaxIdNotice = () => (
  <Notice>เลขนี้จะพิมพ์บนใบเสร็จทุกใบ ลูกค้าทุกคนเห็นได้ ตรวจเลขให้ถูกก่อนบันทึก</Notice>
);
