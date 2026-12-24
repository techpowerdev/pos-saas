import { calculateBill } from '@pos/core';
import { useState } from 'react';
import {
  Button,
  Dialog,
  formatBaht,
  formatPrice,
  Keypad,
  type KeypadKey,
  Notice,
} from '../platform/index.ts';
import { addToCart, formatQuantity } from './cart.ts';
import type { Product } from './catalog.ts';
import styles from './sale.module.css';

/** ไม่เกิน 999.999 */
const MAX_DIGITS = 6;
const KILOGRAM_NAMES = ['กก.', 'กก', 'กิโลกรัม', 'กิโล', 'kg'];

function applyKey(digits: string, key: KeypadKey): string {
  if (key === 'backspace') return digits.slice(0, -1);
  const next = (digits + key).replace(/^0+/, '');
  return next.length > MAX_DIGITS ? digits : next;
}

type WeightDialogProps = {
  product: Product;
  /** มีคนสแกนสินค้าอื่นขณะยังใส่น้ำหนักไม่เสร็จ */
  scanRejected: boolean;
  onAdd: (product: Product, qtyMilli: number) => void;
  onClose: () => void;
};

/** ใส่เป็นหนึ่งในพันของหน่วยขายเสมอ ซึ่งเท่ากับกรัมเมื่อขายเป็นกิโลกรัม */
export function WeightDialog({ product, scanRejected, onAdd, onClose }: WeightDialogProps) {
  const [digits, setDigits] = useState('');
  const { name, unitName, priceSatang } = product;
  const qtyMilli = Number(digits);
  const inGrams = KILOGRAM_NAMES.includes(unitName.trim().toLowerCase());
  const amount =
    qtyMilli > 0
      ? calculateBill({ lines: addToCart([], product, qtyMilli), vatRateBp: null }).totalSatang
      : 0;
  return (
    <Dialog title={name} guardBehind onClose={onClose}>
      <p>
        {formatPrice(priceSatang)} บาท/{unitName}
      </p>
      {scanRejected && <Notice>ใส่น้ำหนักให้เสร็จก่อน แล้วสแกนชิ้นถัดไปอีกครั้ง</Notice>}
      <div className={styles.weight}>
        <span>{inGrams ? 'น้ำหนัก (กรัม)' : `จำนวน (${unitName})`}</span>
        <output aria-label="ตัวเลขที่ใส่">
          {inGrams ? qtyMilli.toLocaleString('en-US') : formatQuantity(qtyMilli)}
        </output>
      </div>
      <div className={styles.weightAmount}>
        <span>
          {formatQuantity(qtyMilli)} {unitName}
        </span>
        <strong>{formatBaht(amount)} บาท</strong>
      </div>
      <Keypad onKey={(key) => setDigits((now) => applyKey(now, key))} />
      <Button variant="next" disabled={qtyMilli === 0} onClick={() => onAdd(product, qtyMilli)}>
        ใส่บิล {formatBaht(amount)}
      </Button>
    </Dialog>
  );
}
