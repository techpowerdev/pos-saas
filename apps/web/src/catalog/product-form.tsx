import {
  type CatalogCategory,
  type CatalogModifierGroup,
  type CatalogProduct,
  MAX_BARCODES,
} from '@pos/core';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import {
  Button,
  Card,
  Dialog,
  Icon,
  type LeaveState,
  Notice,
  SelectField,
  Switch,
  TextField,
} from '../platform/index.ts';
import { scanCharacter } from '../selling/index.ts';
import { BackHeading } from './back-heading.tsx';
import styles from './catalog.module.css';
import { ConflictDialog, productConflicts } from './conflict-dialog.tsx';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import {
  checkDraft,
  type Draft,
  type DraftErrors,
  draftOf,
  EMPTY_DRAFT,
  type FormValues,
  mergeChanges,
  PIECE_UNIT,
  valuesOf,
  WEIGHT_UNIT,
} from './draft.ts';
import { ModifierGroupEditor } from './modifier-group-editor.tsx';
import { ProductModifiers } from './product-modifiers.tsx';
import { saveProduct } from './save.ts';
import { StockCard } from './stock-card.tsx';
import type { StockSource } from './stock-worker.ts';
import { useTask } from './use-task.ts';

type ProductFormProps = {
  /** `null` คือเพิ่มสินค้าใหม่ */
  product: CatalogProduct | null;
  categories: readonly CatalogCategory[];
  modifierGroups: readonly CatalogModifierGroup[];
  /** จำนวนเมนูที่ใช้แต่ละกลุ่มตัวเลือก */
  groupUses: ReadonlyMap<string, number>;
  vatRegistered: boolean;
  /** `null` คือยังเปิดข้อมูลในเครื่องไม่เสร็จ */
  stockSource: StockSource | null;
  onHandChanged: (product: CatalogProduct, onHandMilli: number) => void;
  offline: boolean;
  /** มาจากข้อมูลในเครื่อง ซึ่งไม่มีต้นทุน จึงดูได้อย่างเดียว */
  stale: boolean;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  onLeaveStateChange: (state: LeaveState) => void;
  onSaved: (product: CatalogProduct) => void;
  onArchived: (product: CatalogProduct) => void;
  onGroupChanged: (group: CatalogModifierGroup) => void;
  /** โหลดรายการและหมวดใหม่ เมื่อรู้ว่าที่มีอยู่เก่าแล้ว */
  reload: () => Promise<void>;
  /** ชื่อหน้าที่ `onBack` พากลับไป */
  backTo: string;
  onBack: () => void;
};

const NO_CATEGORY = 'none';
/** รหัสที่บอกว่ารายการที่โหลดไว้เก่าแล้ว */
const STALE_CODES = new Set([
  'product_not_found',
  'category_not_found',
  'modifier_group_not_found',
]);

type Conflict = { mine: FormValues; latest: CatalogProduct };

export function ProductForm(props: ProductFormProps) {
  const { product: saved, categories, modifierGroups, vatRegistered, offline, stale } = props;
  const { client, onLeaveStateChange, reload } = props;
  // ค่าตั้งต้นที่ใช้เทียบว่าผู้ใช้แก้ช่องไหน เปลี่ยนเมื่อรับค่าล่าสุดจากคนอื่นเท่านั้น
  const [base, setBase] = useState(props.product);
  const [draft, setDraft] = useState<Draft>(() => startDraft(props.product));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [archiving, setArchiving] = useState(false);
  /** กลุ่มตัวเลือกที่กำลังแก้ `null` คือกลุ่มใหม่ และ `undefined` คือไม่ได้แก้ */
  const [group, setGroup] = useState<CatalogModifierGroup | null>();
  const [newId] = useState(() => crypto.randomUUID());
  const unconfirmed = useRef<FormValues[]>([]);
  const { busy, error, setError, run } = useTask(props.messageOf);

  // เปิดมาตอนไม่มีเน็ตดูได้อย่างเดียว แต่ถ้าเน็ตหลุดระหว่างกรอกยังพิมพ์ต่อได้
  const [openedOffline] = useState(offline);
  const readOnly = stale || (offline && openedOffline);
  // ค่าบนจอต้องตรงกับค่าที่ส่งไปจนกว่าจะรู้ผล
  const locked = readOnly || busy;

  const unsaved = JSON.stringify(draft) !== JSON.stringify(startDraft(base));
  const leaveState = busy ? 'saving' : unsaved ? 'edited' : 'clean';
  useEffect(() => {
    onLeaveStateChange(leaveState);
    return () => onLeaveStateChange('clean');
  }, [leaveState, onLeaveStateChange]);

  const set = (change: Partial<Draft>) => setDraft((now) => ({ ...now, ...change }));

  const save = () => {
    const hasSavedCost = [base, ...unconfirmed.current].some(
      (product) => product && product.costSatang !== null,
    );
    const { values, errors: found } = checkDraft(draft, hasSavedCost);
    setErrors(found ?? {});
    if (!values) {
      setError('ยังบันทึกไม่ได้ กรุณาแก้ช่องที่มีข้อความสีแดง');
      return;
    }
    run(async () => {
      try {
        const { status, saved } = await saveProduct(client, {
          id: base?.id ?? newId,
          base,
          values,
          unconfirmed: unconfirmed.current,
        });
        if (status === 'saved') props.onSaved(saved);
        else {
          // ค่าล่าสุดอาจใช้หมวดหรือกลุ่มตัวเลือกที่เพิ่งสร้าง
          await reload();
          setConflict({ mine: values, latest: saved });
        }
      } catch (caught) {
        const code = codeOf(caught);
        if (code === 'offline') unconfirmed.current.push(values);
        if (code !== null && STALE_CODES.has(code)) await reload();
        throw caught;
      }
    });
  };

  const archive = (product: CatalogProduct) =>
    run(async () => {
      try {
        await client.archiveProduct(product);
      } catch (caught) {
        const code = codeOf(caught);
        // เลิกขายไปแล้ว อาจเป็นคำสั่งก่อนหน้าที่คำตอบไม่กลับมา
        if (code !== 'product_not_found') {
          if (code !== 'product_changed') throw caught;
          const latest = await client.product(product.id);
          await reload();
          rebase(latest, valuesOf(latest));
          setArchiving(false);
          setError('มีคนแก้สินค้านี้ก่อนคุณ ค่าในหน้านี้เป็นค่าล่าสุดแล้ว ตรวจแล้วกดเลิกขายอีกครั้ง');
          return;
        }
      }
      props.onArchived(product);
    });

  const rebase = (latest: CatalogProduct, values: FormValues) => {
    unconfirmed.current = [];
    setBase(latest);
    setDraft(draftOf(values));
    setErrors({});
    setConflict(null);
  };

  const byWeight = draft.sellBy === 'weight';
  const hasModifiers = draft.modifierGroupIds.length > 0;
  const priceLabel = byWeight ? `ราคาต่อ ${draft.unitName}` : 'ราคาขาย';
  const canSave = !offline && !stale && !busy;

  return (
    <>
      <BackHeading backTo={props.backTo} onBack={props.onBack}>
        {props.product?.name ?? 'เพิ่มสินค้า'}
      </BackHeading>
      {offline && (
        <Notice icon="cloud">
          {readOnly
            ? 'ตอนนี้ไม่มีเน็ต ดูสินค้าได้แต่ยังแก้ไม่ได้ ต่อเน็ตแล้วแก้ได้ทันที การขายยังใช้ได้ตามปกติ'
            : 'เน็ตหลุด ค่าที่กรอกไว้ยังอยู่ กดบันทึกได้เมื่อเน็ตกลับมา อย่าเพิ่งปิดหน้านี้'}
        </Notice>
      )}
      {stale && !offline && (
        <Notice>
          ยังไม่ได้ค่าล่าสุดจากเซิร์ฟเวอร์ จึงดูได้อย่างเดียว
          <Button size="small" onClick={reload}>
            โหลดค่าล่าสุด
          </Button>
        </Notice>
      )}
      {saved?.trackStock && props.stockSource && (
        <StockCard
          product={saved}
          source={props.stockSource}
          client={client}
          messageOf={props.messageOf}
          onHandChanged={(onHandMilli) => props.onHandChanged(saved, onHandMilli)}
        />
      )}
      <form
        className={styles.form}
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (canSave) save();
        }}
      >
        <div className={styles.columns}>
          <div className={styles.fields}>
            <Card>
              <div className={styles.fields}>
                <TextField
                  label="ชื่อสินค้า"
                  autoComplete="off"
                  disabled={locked}
                  value={draft.name}
                  error={errors.name}
                  onChange={(event) => set({ name: event.target.value })}
                />
                <div className={styles.pair}>
                  <TextField
                    label={vatRegistered ? `${priceLabel} (รวม VAT)` : priceLabel}
                    inputMode="decimal"
                    autoComplete="off"
                    suffix="บาท"
                    disabled={locked}
                    value={draft.price}
                    error={errors.priceSatang}
                    onChange={(event) => set({ price: event.target.value })}
                  />
                  {readOnly ? (
                    <TextField label="ต้นทุน" disabled value="ดูได้เมื่อมีเน็ต" />
                  ) : (
                    <TextField
                      label="ต้นทุน (คนขายไม่เห็น)"
                      inputMode="decimal"
                      autoComplete="off"
                      suffix="บาท"
                      disabled={locked}
                      value={draft.cost}
                      error={errors.costSatang}
                      onChange={(event) => set({ cost: event.target.value })}
                    />
                  )}
                </div>
                <div className={styles.pair}>
                  <SelectField
                    label="หมวด"
                    options={[
                      { value: NO_CATEGORY, label: 'ไม่มีหมวด' },
                      ...categories.map(({ id, name }) => ({ value: id, label: name })),
                    ]}
                    disabled={locked}
                    value={draft.categoryId ?? NO_CATEGORY}
                    error={errors.categoryId}
                    onChange={(value) => set({ categoryId: value === NO_CATEGORY ? null : value })}
                  />
                  <TextField
                    label="หน่วย"
                    autoComplete="off"
                    disabled={locked || byWeight}
                    value={draft.unitName}
                    error={errors.unitName}
                    onChange={(event) => set({ unitName: event.target.value })}
                  />
                </div>
              </div>
            </Card>
            <Card>
              <div className={styles.fields}>
                <ProductModifiers
                  ids={draft.modifierGroupIds}
                  groups={modifierGroups}
                  byWeight={byWeight}
                  readOnly={readOnly}
                  disabled={locked}
                  onChange={(modifierGroupIds) => set({ modifierGroupIds })}
                  onEdit={setGroup}
                />
              </div>
            </Card>
          </div>
          <Card>
            <div className={styles.fields}>
              <Barcodes
                barcodes={draft.barcodes}
                error={errors.barcodes}
                disabled={locked}
                onChange={(barcodes) => set({ barcodes })}
              />
              <TextField
                label="รหัสสินค้า (ถ้ามี)"
                autoComplete="off"
                disabled={locked}
                value={draft.sku}
                error={errors.sku}
                onChange={(event) => set({ sku: event.target.value })}
              />
              {vatRegistered && (
                <Switch
                  label="มี VAT"
                  hint="ปิดถ้าเป็นสินค้ายกเว้น เช่น ไข่สด ผักสด"
                  disabled={locked}
                  checked={draft.taxCategory === 'vat'}
                  onChange={(checked) => set({ taxCategory: checked ? 'vat' : 'exempt' })}
                />
              )}
              <Switch
                label="ตัดสต๊อก"
                hint={
                  draft.trackStock && base && !base.trackStock
                    ? 'บันทึกแล้วกด “นับใหม่” ก่อนขาย เพราะที่ขายไประหว่างปิดไว้ไม่ได้ตัดสต๊อก'
                    : 'ปิดไว้ถ้าทำใหม่ทุกครั้ง หรือเป็นค่าบริการ'
                }
                disabled={locked}
                checked={draft.trackStock}
                onChange={(trackStock) => set({ trackStock })}
              />
              {draft.trackStock && (
                <TextField
                  label="เตือนเมื่อเหลือไม่เกิน (ถ้ามี)"
                  inputMode="decimal"
                  autoComplete="off"
                  suffix={draft.unitName}
                  hint="ขึ้นป้าย “ใกล้หมด” ไม่ใส่คือไม่เตือน"
                  disabled={locked}
                  value={draft.lowStock}
                  error={errors.lowStockMilli}
                  onChange={(event) => set({ lowStock: event.target.value })}
                />
              )}
              <Switch
                label="ขายตามน้ำหนัก"
                hint={hasModifiers ? 'เอากลุ่มตัวเลือกออกก่อน จึงขายตามน้ำหนักได้' : 'ราคาเป็นบาทต่อกิโลกรัม'}
                disabled={locked || hasModifiers}
                checked={byWeight}
                onChange={(checked) =>
                  set(
                    checked
                      ? { sellBy: 'weight', unitName: WEIGHT_UNIT }
                      : { sellBy: 'piece', unitName: PIECE_UNIT },
                  )
                }
              />
            </div>
          </Card>
        </div>
        {error && !archiving && !offline && <Notice tone="error">{error}</Notice>}
        <footer className={styles.footer}>
          {props.product && (
            <Button
              variant="danger"
              disabled={!canSave}
              onClick={() => {
                setError(null);
                setArchiving(true);
              }}
            >
              เลิกขายสินค้านี้
            </Button>
          )}
          <div className={styles.save}>
            {offline && <span>บันทึกได้เมื่อมีเน็ต</span>}
            <Button type="submit" variant="next" disabled={!canSave}>
              {busy ? 'กำลังบันทึก' : 'บันทึก'}
            </Button>
          </div>
        </footer>
      </form>
      {conflict && (
        <ConflictDialog
          title="มีคนแก้สินค้านี้ก่อนคุณบันทึก"
          rows={productConflicts(base && valuesOf(base), conflict.mine, valuesOf(conflict.latest), {
            categories,
            modifierGroups,
          })}
          onKeep={() =>
            rebase(
              conflict.latest,
              mergeChanges(base && valuesOf(base), conflict.mine, valuesOf(conflict.latest)),
            )
          }
          onDiscard={() => rebase(conflict.latest, valuesOf(conflict.latest))}
        />
      )}
      {group !== undefined && (
        <ModifierGroupEditor
          group={group}
          usedBy={props.groupUses.get(group?.id ?? '') ?? 0}
          offline={offline}
          stale={stale}
          client={client}
          messageOf={props.messageOf}
          onSaved={(saved) => {
            props.onGroupChanged(saved);
            // กลุ่มที่สร้างจากหน้านี้ใช้กับสินค้านี้ทันที
            if (!group) set({ modifierGroupIds: [...draft.modifierGroupIds, saved.id] });
            setGroup(undefined);
          }}
          reload={reload}
          onClose={() => setGroup(undefined)}
        />
      )}
      {archiving && base && (
        <Dialog title={`เลิกขาย ${base.name}`} onClose={() => setArchiving(false)}>
          <p>
            สินค้าจะหายจากหน้าขายและนำกลับมาไม่ได้ ส่วนบิลเดิมยังอยู่ครบ ถ้าแค่ของหมดให้กด “ตั้งว่าหมด” ในรายการแทน
          </p>
          {unsaved && <p>ค่าที่แก้ไว้ในหน้านี้จะไม่ถูกบันทึก</p>}
          {offline && <Notice icon="cloud">เน็ตหลุด เลิกขายได้เมื่อเน็ตกลับมา</Notice>}
          {error && !offline && <Notice tone="error">{error}</Notice>}
          <Button variant="danger" disabled={!canSave} onClick={() => archive(base)}>
            เลิกขาย
          </Button>
        </Dialog>
      )}
    </>
  );
}

const startDraft = (product: CatalogProduct | null) =>
  product ? draftOf(valuesOf(product)) : EMPTY_DRAFT;

type BarcodesProps = {
  barcodes: readonly string[];
  error: string | undefined;
  disabled: boolean;
  onChange: (barcodes: string[]) => void;
};

function Barcodes({ barcodes, error, disabled, onChange }: BarcodesProps) {
  const setAt = (index: number, code: string) => onChange(barcodes.with(index, code));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    // เครื่องสแกนส่ง Enter ต่อท้าย ต้องไม่บันทึกทั้งที่ยังกรอกไม่เสร็จ
    if (event.key === 'Enter') event.preventDefault();
    if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
    // แป้นพิมพ์ที่ตั้งเป็นภาษาไทยทำให้เลขที่สแกนมาเป็นตัวอักษรไทย
    const character = scanCharacter(event.nativeEvent);
    if (character === null || character === event.key) return;
    event.preventDefault();
    const input = event.currentTarget;
    input.setRangeText(
      character,
      input.selectionStart ?? input.value.length,
      input.selectionEnd ?? input.value.length,
      'end',
    );
    setAt(index, input.value);
  };

  return (
    <>
      {barcodes.map((code, index) => (
        <TextField
          // biome-ignore lint/suspicious/noArrayIndexKey: ช่องไม่สลับที่และไม่มีสถานะของตัวเอง
          key={index}
          label={index === 0 ? 'บาร์โค้ด (ถ้ามี)' : `บาร์โค้ดที่ ${index + 1}`}
          autoComplete="off"
          disabled={disabled}
          value={code}
          error={index === 0 ? error : undefined}
          onChange={(event) => setAt(index, event.target.value)}
          onKeyDown={(event) => onKeyDown(event, index)}
        />
      ))}
      {!disabled && barcodes.length < MAX_BARCODES && barcodes.at(-1)?.trim() !== '' && (
        <Button size="small" onClick={() => onChange([...barcodes, ''])}>
          <Icon name="plus" size={20} />
          เพิ่มบาร์โค้ดอีกเลข
        </Button>
      )}
    </>
  );
}
