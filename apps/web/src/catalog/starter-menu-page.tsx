import { type Catalog, STARTER_MODIFIER_GROUPS } from '@pos/core';
import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  formatPrice,
  type LeaveState,
  Notice,
  TextField,
} from '../platform/index.ts';
import { BackHeading } from './back-heading.tsx';
import styles from './catalog.module.css';
import type { CatalogClient, Connection } from './connection.ts';
import { buildStarter, checkStarter, type StarterRow, starterRows } from './starter-draft.ts';
import { UnknownResult } from './unknown-result.tsx';
import { useImport } from './use-import.ts';

type StarterMenuPageProps = {
  catalog: Catalog;
  offline: boolean;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  onLeaveStateChange: (state: LeaveState) => void;
  reload: () => Promise<void>;
  onSaved: (count: number) => void;
  backTo: string;
  onBack: () => void;
};

/** เช่น "ขนาด (ปกติ, ใหญ่ +10)" */
const groupText = (key: keyof typeof STARTER_MODIFIER_GROUPS) => {
  const { name, options } = STARTER_MODIFIER_GROUPS[key];
  const choices = options.map(({ name, priceSatang }) =>
    priceSatang > 0 ? `${name} +${formatPrice(priceSatang)}` : name,
  );
  return `${name} (${choices.join(', ')})`;
};

/** เมนูร้านกาแฟตัวอย่าง แก้หรือเอาออกได้ก่อนบันทึก */
export function StarterMenuPage(props: StarterMenuPageProps) {
  const { catalog, offline, client, messageOf, onLeaveStateChange, reload } = props;
  const [draft, setDraft] = useState(starterRows);
  const { busy, error, pending, isUnknown, send } = useImport<StarterRow[]>({
    client,
    messageOf,
    reload,
    onSaved: ({ batch }) => props.onSaved(batch.products.length),
  });
  const rows = pending?.shown ?? draft;
  const latest = useMemo(() => checkStarter(draft, catalog.products), [draft, catalog.products]);
  const { ready, errors, existing } = latest;
  const count = pending?.batch.products.length ?? ready.length;

  const [untouched] = useState(draft);
  const leaveState = pending ? 'saving' : draft === untouched ? 'clean' : 'edited';
  useEffect(() => {
    onLeaveStateChange(leaveState);
    return () => onLeaveStateChange('clean');
  }, [leaveState, onLeaveStateChange]);

  const change = (key: string, part: Partial<StarterRow>) =>
    setDraft(draft.map((row) => (row.key === key ? { ...row, ...part } : row)));
  // หลังส่งแล้วไม่รู้ผล ให้กดได้ทันที ไม่ต้องรอรอบถัดไปที่แอปรู้ว่าเน็ตกลับมา
  const canSend = isUnknown || (!pending && !offline && ready.length > 0 && errors.size === 0);
  const footnote = isUnknown
    ? 'แก้รายการไม่ได้จนกว่าจะรู้ผล'
    : offline
      ? 'เพิ่มได้เมื่อมีเน็ต'
      : errors.size > 0
        ? `ต้องแก้ ${errors.size} รายการก่อน`
        : ready.length === 0
          ? 'เลือกอย่างน้อยหนึ่งเมนู'
          : '';

  return (
    <>
      <BackHeading backTo={props.backTo} onBack={props.onBack}>
        เมนูตัวอย่าง
      </BackHeading>
      {isUnknown ? (
        <UnknownResult />
      ) : (
        <Notice>
          ราคาเป็นตัวอย่าง หน่วยเป็นบาท แก้ให้ตรงกับร้านก่อนเพิ่ม ยังไม่มีอะไรถูกบันทึก
          {catalog.vatRegistered && ' ทุกเมนูมี VAT และราคารวม VAT แล้ว'}
        </Notice>
      )}
      {offline && !isUnknown && (
        <Notice icon="cloud">ตอนนี้ไม่มีเน็ต แก้รายการต่อได้ กดเพิ่มได้เมื่อเน็ตกลับมา</Notice>
      )}
      {error && !isUnknown && <Notice tone="error">{error}</Notice>}
      {[...new Set(rows.map(({ categoryName }) => categoryName))].map((categoryName) => {
        const items = rows.filter((row) => row.categoryName === categoryName);
        const groups = [...new Set(items.flatMap(({ groups }) => groups))];
        return (
          <Card key={categoryName}>
            <div className={styles.fields}>
              <h2 className={styles.cardTitle}>{categoryName}</h2>
              <ul className={styles.starter}>
                {items.map(({ key, isIncluded, name, price }) => {
                  const isLocked = pending !== null;
                  const isExisting = isIncluded && !pending && existing.has(key);
                  const problem = pending ? undefined : errors.get(key);
                  return (
                    <li key={key} className={styles.starterRow}>
                      <label className={styles.pick}>
                        <input
                          type="checkbox"
                          aria-label={`เพิ่ม ${key}`}
                          checked={isIncluded}
                          disabled={isLocked}
                          onChange={(event) => change(key, { isIncluded: event.target.checked })}
                        />
                      </label>
                      <div className={styles.starterFields}>
                        <TextField
                          label={`ชื่อเมนู ${key}`}
                          hideLabel
                          maxLength={200}
                          autoComplete="off"
                          disabled={isLocked || !isIncluded}
                          value={name}
                          error={problem?.name}
                          hint={isExisting ? 'มีในร้านแล้ว ไม่เพิ่มซ้ำ' : undefined}
                          onChange={(event) => change(key, { name: event.target.value })}
                        />
                        <TextField
                          label={`ราคา ${key} (บาท)`}
                          hideLabel
                          inputMode="decimal"
                          autoComplete="off"
                          disabled={isLocked || !isIncluded}
                          value={price}
                          error={problem?.price}
                          onChange={(event) => change(key, { price: event.target.value })}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              {groups.length > 0 && (
                <p className={styles.hint}>
                  เครื่องดื่มเย็นมีตัวเลือก {groups.map(groupText).join(', ')} แก้ทีหลังได้ที่ “ตัวเลือกเมนู”
                </p>
              )}
            </div>
          </Card>
        );
      })}
      <footer className={styles.footer}>
        <div className={styles.save}>
          <span>{footnote}</span>
          <Button
            variant="next"
            disabled={!canSend}
            onClick={() =>
              send(pending ?? { batch: buildStarter(ready, catalog.categories), shown: draft })
            }
          >
            {busy ? 'กำลังเพิ่ม' : isUnknown ? 'ลองเพิ่มอีกครั้ง' : `เพิ่ม ${count} รายการ`}
          </Button>
        </div>
      </footer>
    </>
  );
}
