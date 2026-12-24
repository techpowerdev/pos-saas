import type { Catalog, CatalogModifierGroup } from '@pos/core';
import { useMemo, useState } from 'react';
import { Button, Card, Icon, Notice } from '../platform/index.ts';
import { BackHeading } from './back-heading.tsx';
import styles from './catalog.module.css';
import type { CatalogClient, Connection } from './connection.ts';
import { groupSummary } from './modifier-draft.ts';
import { ModifierGroupEditor } from './modifier-group-editor.tsx';

type ModifierGroupPageProps = {
  catalog: Catalog;
  offline: boolean;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  onChanged: (group: CatalogModifierGroup) => void;
  reload: () => Promise<void>;
  onBack: () => void;
};

/** กลุ่มตัวเลือกทั้งร้าน */
export function ModifierGroupPage(props: ModifierGroupPageProps) {
  const { catalog, offline, onChanged, onBack, ...rest } = props;
  const { modifierGroups, products } = catalog;
  /** `undefined` คือไม่ได้เปิดหน้าต่าง */
  const [open, setOpen] = useState<CatalogModifierGroup | null>();
  const counts = useMemo(() => countUses(products), [products]);
  const close = () => setOpen(undefined);

  return (
    <>
      <BackHeading onBack={onBack}>ตัวเลือกเมนู</BackHeading>
      {offline && <Notice icon="cloud">ตอนนี้ไม่มีเน็ต แก้ตัวเลือกได้เมื่อเน็ตกลับมา</Notice>}
      {modifierGroups.length === 0 ? (
        <p className={styles.empty}>ยังไม่มีกลุ่มตัวเลือก เช่น ขนาด ความหวาน หรือท็อปปิง</p>
      ) : (
        <Card>
          <ul className={styles.rows}>
            {modifierGroups.map((group) => {
              const { rule, names } = groupSummary(group);
              return (
                <li key={group.id} className={styles.row}>
                  <span className={styles.name}>
                    <strong>{group.name}</strong>
                    <span>{names}</span>
                    <span>
                      {rule} ใช้กับ {counts.get(group.id) ?? 0} เมนู
                    </span>
                  </span>
                  <Button
                    size="small"
                    aria-label={`แก้ ${group.name}`}
                    onClick={() => setOpen(group)}
                  >
                    แก้
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <Button disabled={offline} onClick={() => setOpen(null)}>
        <Icon name="plus" />
        สร้างกลุ่มตัวเลือก
      </Button>
      {open !== undefined && (
        <ModifierGroupEditor
          {...rest}
          group={open}
          usedBy={counts.get(open?.id ?? '') ?? 0}
          offline={offline}
          stale={false}
          onSaved={(group) => {
            onChanged(group);
            close();
          }}
          onArchived={close}
          onClose={close}
        />
      )}
    </>
  );
}

/** จำนวนเมนูที่ใช้แต่ละกลุ่ม */
export function countUses(products: Catalog['products']): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of products.flatMap(({ modifierGroupIds }) => modifierGroupIds)) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
