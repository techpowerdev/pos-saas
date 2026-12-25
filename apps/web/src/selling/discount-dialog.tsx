import { type Discount, discountTotals } from '@pos/core';
import { useState } from 'react';
import {
  Button,
  ChoiceGroup,
  Dialog,
  formatBaht,
  ignoreRepeatTap,
  Keypad,
  type KeypadKey,
  Notice,
} from '../platform/index.ts';
import type { Cart, CartLine } from '../sync/index.ts';
import { modifierNames, setLineDiscount } from './cart.ts';
import { calculateCart, isOverCap, type Seller } from './discount.ts';
import styles from './sale.module.css';

type Unit = Discount['type'];
const UNITS = [
  { value: 'percent', label: 'เปอร์เซ็นต์' },
  { value: 'amount', label: 'บาท' },
] as const satisfies readonly { value: Unit; label: string }[];
const QUICK_CHOICES = ['5', '10', '20'];
/** ไม่เกิน 999,999 */
const MAX_DIGITS = 6;

const toDiscount = (unit: Unit, digits: string): Discount =>
  unit === 'percent'
    ? { type: 'percent', bp: Number(digits) * 100 }
    : { type: 'amount', satang: Number(digits) * 100 };

const digitsOf = (discount: Discount | null) =>
  discount ? String((discount.type === 'percent' ? discount.bp : discount.satang) / 100) : '';

type DiscountDialogProps = {
  cart: Cart;
  /** ลดเฉพาะแถวนี้ `null` คือลดทั้งบิล */
  line: CartLine | null;
  vatRateBp: number | null;
  seller: Seller;
  /** มีคนสแกนสินค้าขณะยังใส่ส่วนลดไม่เสร็จ */
  scanRejected: boolean;
  onApply: (cart: Cart) => void;
  onClose: () => void;
};

export function DiscountDialog(props: DiscountDialogProps) {
  const { cart, line, vatRateBp, seller, scanRejected, onApply, onClose } = props;
  const current = (line ? line.discount : cart.discount) ?? null;
  const [unit, setUnit] = useState<Unit>(current?.type ?? 'percent');
  const [digits, setDigits] = useState(() => digitsOf(current));
  /** เลขเดิมที่เปิดมาเจอ กดตัวแรกแล้วเริ่มใหม่ ไม่ต่อท้าย */
  const [isUntouched, setIsUntouched] = useState(true);

  const withDiscount = (discount: Discount | null): Cart => ({
    ...cart,
    approval: null,
    ...(line ? { lines: setLineDiscount(cart.lines, line.id, discount) } : { discount }),
  });
  const press = (key: KeypadKey) => {
    setIsUntouched(false);
    if (key === 'backspace') return setDigits((now) => now.slice(0, -1));
    const next = ((isUntouched ? '' : digits) + key).replace(/^0+/, '');
    if (next.length <= MAX_DIGITS) setDigits(next);
  };

  const isTooMuch = unit === 'percent' && Number(digits) > 100;
  const next = Number(digits) > 0 && !isTooMuch ? withDiscount(toDiscount(unit, digits)) : null;
  const bill = next && calculateCart(next, vatRateBp);
  // ลดเฉพาะแถว แสดงยอดของแถวนั้นโดยไม่รวมส่วนลดทั้งบิล
  const row = line && next?.lines.find(({ id }) => id === line.id);
  const shown = row ? calculateCart({ lines: [row], discount: null }, vatRateBp) : bill;
  const cap = seller.discountCapBp / 100;
  let title = 'ส่วนลดทั้งบิล';
  if (line) title = `ลดราคา ${[line.name, modifierNames(line)].filter(Boolean).join(' ')}`;

  return (
    <Dialog title={title} guardBehind onClose={onClose}>
      {scanRejected && <Notice>ใส่ส่วนลดให้เสร็จก่อน แล้วสแกนชิ้นถัดไปอีกครั้ง</Notice>}
      <ChoiceGroup
        label="หน่วยของส่วนลด"
        hideLabel
        options={UNITS}
        value={unit}
        onChange={(value) => {
          setUnit(value);
          setDigits('');
        }}
      />
      <div className={styles.weight}>
        <span>ลด</span>
        <output aria-label="ตัวเลขที่ใส่">
          {Number(digits).toLocaleString('en-US')} {unit === 'percent' ? '%' : 'บาท'}
        </output>
      </div>
      <div className={styles.quickDiscounts}>
        {QUICK_CHOICES.map((value) => (
          <Button
            key={value}
            size="small"
            onClick={() => {
              setDigits(value);
              setIsUntouched(true);
            }}
          >
            {value} {unit === 'percent' ? '%' : 'บาท'}
          </Button>
        ))}
      </div>
      <Keypad onKey={press} />
      <footer className={styles.optionsFoot}>
        {isTooMuch && <Notice tone="error">ลดได้ไม่เกิน 100%</Notice>}
        {bill && isOverCap(bill, seller) && (
          <Notice icon="lock">
            {cap === 0
              ? 'ร้านนี้ให้ใส่ PIN เจ้าของทุกครั้งที่ลดราคา'
              : `ส่วนลดของบิลนี้เกิน ${cap}% ต้องให้เจ้าของใส่ PIN`}
          </Notice>
        )}
        <Button
          variant="next"
          disabled={!next}
          onClick={({ nativeEvent }) => {
            // หน้าใส่ PIN อาจเปิดทับตรงปุ่มนี้พอดี
            ignoreRepeatTap(nativeEvent);
            if (next) onApply(next);
          }}
        >
          {shown
            ? `ลด ${formatBaht(line ? discountTotals(shown).discountSatang : shown.billDiscountSatang)} เหลือ ${formatBaht(shown.totalSatang)}`
            : 'ใส่จำนวนที่จะลด'}
        </Button>
        {current && <Button onClick={() => onApply(withDiscount(null))}>เอาส่วนลดออก</Button>}
      </footer>
    </Dialog>
  );
}
