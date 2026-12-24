import { type CatalogModifierGroup, MAX_PRODUCT_MODIFIER_GROUPS } from '@pos/core';
import { useState } from 'react';
import { Button, Dialog, Icon } from '../platform/index.ts';
import styles from './catalog.module.css';
import { groupSummary } from './modifier-draft.ts';

type ProductModifiersProps = {
  ids: readonly string[];
  groups: readonly CatalogModifierGroup[];
  byWeight: boolean;
  readOnly: boolean;
  disabled: boolean;
  onChange: (ids: string[]) => void;
  /** `null` คือสร้างกลุ่มใหม่ */
  onEdit: (group: CatalogModifierGroup | null) => void;
};

/** กลุ่มตัวเลือกที่สินค้าใช้ ตามลำดับที่หน้าขายแสดง */
export function ProductModifiers(props: ProductModifiersProps) {
  const { ids, groups, byWeight, readOnly, disabled, onChange, onEdit } = props;
  const [adding, setAdding] = useState(false);
  const unused = groups.filter(({ id }) => !ids.includes(id));

  const moveUp = (index: number) => {
    const next = [...ids];
    next.splice(index - 1, 0, ...next.splice(index, 1));
    onChange(next);
  };

  return (
    <>
      <h2 className={styles.cardTitle}>ตัวเลือกเมนู</h2>
      {ids.length === 0 && (
        <p className={styles.hint}>
          {byWeight ? 'สินค้าที่ขายตามน้ำหนักใช้ตัวเลือกไม่ได้' : 'เช่น ขนาด ความหวาน หรือท็อปปิง'}
        </p>
      )}
      {ids.length > 0 && (
        <ul className={styles.modifiers}>
          {ids.map((id, index) => {
            const group = groups.find((item) => item.id === id);
            const name = group?.name ?? 'กลุ่มที่เลิกใช้แล้ว';
            const summary = group && groupSummary(group);
            return (
              <li key={id}>
                <span className={styles.name}>
                  <strong>{name}</strong>
                  <span>{summary ? summary.names : 'เอาออกก่อนบันทึก'}</span>
                  {summary && <span>{summary.rule}</span>}
                </span>
                <div className={styles.actions}>
                  {group && (
                    <Button
                      size="small"
                      disabled={disabled}
                      aria-label={`แก้กลุ่ม ${name}`}
                      onClick={() => onEdit(group)}
                    >
                      แก้
                    </Button>
                  )}
                  <Button
                    size="small"
                    disabled={disabled || index === 0}
                    aria-label={`เลื่อนขึ้น ${name}`}
                    onClick={() => moveUp(index)}
                  >
                    เลื่อนขึ้น
                  </Button>
                  <Button
                    size="small"
                    disabled={disabled}
                    aria-label={`เอาออก ${name}`}
                    onClick={() => onChange(ids.filter((item) => item !== id))}
                  >
                    เอาออก
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!byWeight && !readOnly && ids.length < MAX_PRODUCT_MODIFIER_GROUPS && (
        <Button size="small" disabled={disabled} onClick={() => setAdding(true)}>
          <Icon name="plus" size={20} />
          เพิ่มกลุ่มตัวเลือก
        </Button>
      )}
      {adding && (
        <Dialog title="เพิ่มกลุ่มตัวเลือก" onClose={() => setAdding(false)}>
          {unused.length > 0 && (
            <ul className={styles.rows}>
              {unused.map((group) => (
                <li key={group.id} className={styles.row}>
                  <button
                    type="button"
                    className={styles.open}
                    onClick={() => {
                      onChange([...ids, group.id]);
                      setAdding(false);
                    }}
                  >
                    <span className={styles.name}>
                      <strong>{group.name}</strong>
                      <span>{groupSummary(group).names}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button
            onClick={() => {
              setAdding(false);
              onEdit(null);
            }}
          >
            <Icon name="plus" />
            สร้างกลุ่มใหม่
          </Button>
        </Dialog>
      )}
    </>
  );
}
