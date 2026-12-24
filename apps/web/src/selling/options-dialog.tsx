import { calculateBill } from '@pos/core';
import { useState } from 'react';
import {
  Button,
  ChoiceButton,
  Dialog,
  formatBaht,
  formatPrice,
  Notice,
  QuantityStepper,
} from '../platform/index.ts';
import type { CartModifier } from '../sync/index.ts';
import { addToCart } from './cart.ts';
import type { ModifierGroup, Product } from './catalog.ts';
import {
  defaultPicks,
  missingGroups,
  pickedModifiers,
  soldOutGroups,
  togglePick,
} from './options.ts';
import styles from './sale.module.css';

function hintOf({ minSelect, maxSelect }: ModifierGroup): string {
  if (minSelect > 0) return maxSelect > 1 ? 'ต้องเลือก ได้หลายอย่าง' : 'ต้องเลือก 1 อย่าง';
  return maxSelect > 1 ? 'ไม่บังคับ เลือกได้หลายอย่าง' : 'ไม่บังคับ';
}

const joinNames = (groups: readonly ModifierGroup[]) => groups.map(({ name }) => name).join(', ');

type OptionsDialogProps = {
  product: Product;
  groups: readonly ModifierGroup[];
  /** มีคนสแกนสินค้าอื่นขณะยังเลือกไม่เสร็จ */
  scanRejected: boolean;
  onAdd: (product: Product, qtyMilli: number, modifiers: CartModifier[]) => void;
  onClose: () => void;
};

/** เลือกค่าปกติไว้ให้แล้ว เมนูธรรมดาจึงกดใส่บิลได้ทันที */
export function OptionsDialog(props: OptionsDialogProps) {
  const { product, groups, scanRejected, onAdd, onClose } = props;
  const [picked, setPicked] = useState(() => defaultPicks(groups));
  const [quantity, setQuantity] = useState(1);

  const soldOut = soldOutGroups(groups);
  const missing = missingGroups(groups, picked);
  const modifiers = pickedModifiers(groups, picked);
  const lines = addToCart([], product, quantity * 1000, modifiers);
  const amount = calculateBill({ lines, vatRateBp: null }).totalSatang;
  let problem: string | null = null;
  if (soldOut.length > 0) problem = `ขายเมนูนี้ไม่ได้ เพราะ ${joinNames(soldOut)} หมดทุกตัวเลือก`;
  else if (missing.length > 0) problem = `ยังไม่ได้เลือก ${joinNames(missing)}`;

  return (
    <Dialog title={product.name} guardBehind onClose={onClose}>
      {scanRejected && <Notice>เลือกเมนูนี้ให้เสร็จก่อน แล้วสแกนชิ้นถัดไปอีกครั้ง</Notice>}
      {groups.map((group) => (
        <fieldset key={group.id} className={styles.optionGroup}>
          <legend>
            {group.name} <small>{hintOf(group)}</small>
          </legend>
          <div className={styles.options}>
            {group.modifiers.map(({ id, name, priceSatang, isAvailable }) => (
              <ChoiceButton
                key={id}
                selected={picked.has(id)}
                disabled={!isAvailable}
                onClick={() => setPicked((now) => togglePick(group, now, id))}
              >
                <span className={styles.optionName}>{name}</span>
                {priceSatang > 0 && <span>+{formatPrice(priceSatang)}</span>}
                {!isAvailable && <span>หมด</span>}
              </ChoiceButton>
            ))}
          </div>
        </fieldset>
      ))}
      <footer className={styles.optionsFoot}>
        {problem && <Notice>{problem}</Notice>}
        <div className={styles.optionsAdd}>
          <QuantityStepper name={product.name} value={quantity} onChange={setQuantity} />
          <Button
            variant="next"
            disabled={problem !== null}
            onClick={() => onAdd(product, quantity * 1000, modifiers)}
          >
            ใส่บิล {formatBaht(amount)}
          </Button>
        </div>
      </footer>
    </Dialog>
  );
}
