import type { Catalog, ProductImport } from '@pos/core';
import { MAX_PRODUCTS } from '@pos/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Card,
  formatPrice,
  formatQuantity,
  type LeaveState,
  Notice,
  SelectField,
} from '../platform/index.ts';
import { BackHeading } from './back-heading.tsx';
import styles from './catalog.module.css';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import {
  assignColumn,
  type Columns,
  columnsOf,
  guessColumns,
  guessHeader,
  guessSheet,
  IMPORT_FIELDS,
  type ImportField,
  isWithoutVat,
  MAX_HEADER_ROWS,
  NO_HEADER,
} from './import-columns.ts';
import { readImportFile, type Sheet } from './import-file.ts';
import { fieldLabels, ImportRowDialog } from './import-row-dialog.tsx';
import {
  buildImport,
  checkRows,
  type FreshRow,
  type ImportCheck,
  type InvalidRow,
  type RowText,
  readRows,
} from './import-rows.ts';
import templateUrl from './product-import-template.xlsx?url&no-inline';
import { useTask } from './use-task.ts';

type ImportPageProps = {
  catalog: Catalog;
  offline: boolean;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  onLeaveStateChange: (state: LeaveState) => void;
  /** โหลดรายการสินค้าล่าสุด */
  reload: () => Promise<void>;
  onBack: () => void;
};

type Source = { fileName: string; sheets: Sheet[] };
type Mapping = { sheetIndex: number; headerIndex: number; columns: Columns };
/** ชุดที่ส่งไปแล้วแต่ยังไม่รู้ผล ต้องส่งชุดเดิมซ้ำ และจอต้องตรงกับชุดนั้น */
type Pending = { batch: ProductImport; check: ImportCheck };

/** เซิร์ฟเวอร์ตอบแบบนี้เมื่อยังไม่ได้บันทึกชุดนี้แน่นอน */
const NOT_SAVED = new Set(['import_conflict', 'catalog_full', 'bad_request']);
const NONE = 'none';
const count = (value: number) => value.toLocaleString('en');

function mappingOf(sheets: readonly Sheet[], sheetIndex: number, vatRegistered: boolean): Mapping {
  const sheet = sheets[sheetIndex];
  const headerIndex = sheet ? guessHeader(sheet) : 0;
  return {
    sheetIndex,
    headerIndex,
    columns: guessColumns(sheet?.rows[headerIndex], vatRegistered),
  };
}

export function ImportPage(props: ImportPageProps) {
  const { catalog, offline, client, onLeaveStateChange, reload, onBack } = props;
  const [step, setStep] = useState<'file' | 'columns' | 'check'>('file');
  const [source, setSource] = useState<Source | null>(null);
  const [mapping, setMapping] = useState<Mapping>({ sheetIndex: 0, headerIndex: 0, columns: {} });
  const [edits, setEdits] = useState<ReadonlyMap<number, RowText>>(new Map());
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  const [imported, setImported] = useState<ReadonlyMap<number, string>>(new Map());
  const [pending, setPending] = useState<Pending | null>(null);
  const [editing, setEditing] = useState<{ number: number; text: RowText } | null>(null);
  const { busy, error, setError, run } = useTask(props.messageOf);

  const sheet = source?.sheets[mapping.sheetIndex];
  const input = useMemo(
    () => sheet && { sheet, ...mapping, catalog, edits, skipped, imported },
    [sheet, mapping, catalog, edits, skipped, imported],
  );
  const latest = useMemo(
    () => (step === 'check' && input ? checkRows(input) : null),
    [step, input],
  );
  const check = pending?.check ?? latest;

  // นำเข้าแล้วและไม่มีแถวไหนรอเข้าอีก จึงออกได้โดยไม่ต้องถาม
  const isDone = imported.size > 0 && check?.fresh.length === 0;
  const leaveState = pending ? 'saving' : source && !isDone ? 'edited' : 'clean';
  useEffect(() => {
    onLeaveStateChange(leaveState);
    return () => onLeaveStateChange('clean');
  }, [leaveState, onLeaveStateChange]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: เลื่อนขึ้นบนเมื่อเปลี่ยนขั้นเท่านั้น
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step]);

  const choose = (file: File) =>
    run(async () => {
      const { sheets, error } = await readImportFile(file);
      if (!sheets) {
        setError(error);
        return;
      }
      setSource({ fileName: file.name, sheets });
      setMapping(mappingOf(sheets, guessSheet(sheets), catalog.vatRegistered));
      setEdits(new Map());
      setSkipped(new Set());
      setStep('columns');
    });

  const changeMapping = (change: Mapping) => {
    // เลขแถวของแผ่นงานอื่นเป็นคนละแถวกัน
    setEdits(new Map());
    setSkipped(new Set());
    setMapping(change);
  };

  const send = (sending: Pending) => {
    const wasUnknown = pending !== null;
    setPending(sending);
    run(async () => {
      try {
        await client.importProducts(sending.batch);
      } catch (caught) {
        const code = codeOf(caught);
        const isUnknown = code === 'offline' || (wasUnknown && !NOT_SAVED.has(code ?? ''));
        if (code === 'import_conflict' || code === 'catalog_full') await reload();
        if (!isUnknown) setPending(null);
        throw caught;
      }
      const added = sending.check.fresh.map(
        ({ number }, index) => [number, sending.batch.products[index]?.id ?? ''] as const,
      );
      setImported((now) => new Map([...now, ...added]));
      setPending(null);
      await reload();
    });
  };

  if (step === 'file' || !source || !sheet) {
    return (
      <ChooseFile
        busy={busy}
        error={error}
        fileName={source?.fileName ?? null}
        onChoose={choose}
        onContinue={() => {
          setError(null);
          setStep('columns');
        }}
        onBack={onBack}
      />
    );
  }

  const labels = fieldLabels(catalog.vatRegistered);
  if (step === 'columns' || !check) {
    return (
      <MapColumns
        source={source}
        sheet={sheet}
        mapping={mapping}
        labels={labels}
        vatRegistered={catalog.vatRegistered}
        onChange={changeMapping}
        onColumns={(columns) => changeMapping({ ...mapping, columns })}
        onNext={() => setStep('check')}
        onBack={() => setStep('file')}
      />
    );
  }

  const isUnknown = pending !== null && !busy;
  const freshCount = check.fresh.length;
  // หลังส่งแล้วไม่รู้ผล ให้กดได้ทันที ไม่ต้องรอรอบถัดไปที่แอปรู้ว่าเน็ตกลับมา
  const canSend = isUnknown || (freshCount > 0 && !check.limitError && !busy && !offline);
  // เปลี่ยนไฟล์หรือคอลัมน์หลังนำเข้าแล้วไม่ได้ เพราะเลขแถวที่จำไว้เป็นของไฟล์นี้
  const back =
    imported.size > 0 || pending
      ? { onBack }
      : {
          backTo: 'จับคู่',
          onBack: () => {
            setError(null);
            setStep('columns');
          },
        };
  const onEdit = pending ? undefined : (row: { number: number; text: RowText }) => setEditing(row);

  return (
    <>
      <BackHeading {...back}>{isDone ? 'นำเข้าแล้ว' : 'ตรวจก่อนนำเข้า'}</BackHeading>
      {isUnknown && (
        <Notice tone="error" icon="cloud">
          <strong>ยังไม่รู้ว่านำเข้าสำเร็จหรือไม่</strong>
          <br />
          เน็ตหลุดก่อนได้คำตอบ รายการยังอยู่ครบ กดอีกครั้งได้เลย สินค้าจะไม่ซ้ำ
        </Notice>
      )}
      {offline && !isUnknown && (
        <Notice icon="cloud">ตอนนี้ไม่มีเน็ต ตรวจและแก้ต่อได้ กดนำเข้าได้เมื่อเน็ตกลับมา อย่าเพิ่งปิดหน้านี้</Notice>
      )}
      {error && !isUnknown && <Notice tone="error">{error}</Notice>}
      {imported.size > 0 && (
        <Notice icon="ok">
          <strong>นำเข้าแล้ว {count(imported.size)} ตัว</strong>
          <br />
          เครื่องขายเห็นสินค้าใหม่ภายใน 5 นาที
        </Notice>
      )}
      {!isDone && (
        <dl className={styles.totals}>
          <Total value={freshCount} label="สินค้าใหม่" />
          <Total value={check.existing.length} label="มีในร้านแล้ว ข้าม" />
          <Total value={check.invalid.length} label="ต้องแก้" isBad={check.invalid.length > 0} />
        </dl>
      )}
      {check.limitError && <Notice tone="error">{check.limitError}</Notice>}
      <RowCard
        title={`ต้องแก้ ${count(check.invalid.length)} แถว`}
        rows={check.invalid}
        first={20}
        onEdit={onEdit}
        note="แก้ตรงนี้ หรือแก้ในไฟล์แล้วนำเข้าใหม่ก็ได้ ตัวที่เข้าแล้วจะถูกข้าม ไม่ซ้ำ"
        detail={(row) => <em>{errorText(row, labels)}</em>}
      />
      {!isDone && (
        <>
          <RowCard
            title={`บาร์โค้ดอาจขาดเลข 0 ข้างหน้า ${count(check.shortBarcodes.length)} แถว`}
            rows={check.shortBarcodes}
            onEdit={onEdit}
            note="เทียบกับตัวสินค้า ถ้าเลขครบแล้วไม่ต้องแก้"
            detail={({ text }) => <span>{text.barcode}</span>}
          />
          {freshCount > 0 && <Effects check={check} vatRegistered={catalog.vatRegistered} />}
          <RowCard
            title={`สินค้าใหม่ ${count(freshCount)} ตัว`}
            rows={check.fresh}
            detail={(row) => <span>{freshText(row)}</span>}
            end={({ values }) =>
              values.sellBy === 'weight'
                ? `${formatPrice(values.priceSatang)} / ${values.unitName}`
                : formatPrice(values.priceSatang)
            }
          />
          <RowCard
            title={`มีในร้านแล้ว ${count(check.existing.length)} ตัว`}
            rows={check.existing}
            note="ข้ามไป ราคาและข้อมูลเดิมไม่เปลี่ยน"
            detail={({ sameAs }) => <span>ตรงกับ {sameAs}</span>}
          />
        </>
      )}
      <footer className={styles.footer}>
        <div className={styles.save}>
          {isDone ? (
            <Button variant="next" onClick={onBack}>
              ไปหน้าสินค้า
            </Button>
          ) : (
            <>
              <span>{footnote({ offline, isUnknown, check })}</span>
              <Button
                variant="next"
                disabled={!canSend}
                onClick={() =>
                  send(pending ?? { batch: buildImport(check, catalog.categories), check })
                }
              >
                {busy ? 'กำลังนำเข้า' : isUnknown ? 'ลองนำเข้าอีกครั้ง' : `นำเข้า ${count(freshCount)} ตัว`}
              </Button>
            </>
          )}
        </div>
      </footer>
      {editing && input && (
        <ImportRowDialog
          row={editing}
          fields={IMPORT_FIELDS.filter(
            (field) =>
              field === 'name' || field === 'price' || mapping.columns[field] !== undefined,
          )}
          labels={labels}
          categories={[...catalog.categories.map(({ name }) => name), ...check.newCategories]}
          check={(text) => {
            const edited = checkRows({ ...input, edits: new Map(edits).set(editing.number, text) });
            return edited.invalid.find(({ number }) => number === editing.number)?.errors ?? {};
          }}
          onSave={(text) => {
            setEdits(new Map(edits).set(editing.number, text));
            setEditing(null);
          }}
          onSkip={() => {
            setSkipped(new Set(skipped).add(editing.number));
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function footnote(state: { offline: boolean; isUnknown: boolean; check: ImportCheck }): string {
  if (state.isUnknown) return 'แก้รายการไม่ได้จนกว่าจะรู้ผล';
  if (state.offline) return 'นำเข้าได้เมื่อมีเน็ต';
  const { fresh, invalid } = state.check;
  if (fresh.length === 0) return 'ไม่มีสินค้าใหม่ให้นำเข้า';
  return invalid.length > 0 ? `${count(invalid.length)} แถวที่ต้องแก้จะยังไม่เข้า` : '';
}

const errorText = ({ text, errors }: InvalidRow, labels: Record<ImportField, string>) =>
  IMPORT_FIELDS.flatMap((field) => {
    const message = errors[field];
    if (!message) return [];
    // ช่องที่ว่างและแถวที่ซ้ำ ข้อความบอกครบแล้ว
    const isPlain = text[field].trim() === '' || message.includes('ซ้ำกับแถว');
    return [isPlain ? message : `${labels[field]} “${text[field]}” ${message}`];
  }).join(' ');

const freshText = ({ values, openingMilli, categoryName }: FreshRow) =>
  [
    categoryName ?? 'ไม่มีหมวด',
    openingMilli === null
      ? 'ไม่ตัดสต๊อก'
      : `ยอดตั้งต้น ${formatQuantity(openingMilli)} ${values.unitName}`,
  ].join(' ');

type ChooseFileProps = {
  busy: boolean;
  error: string | null;
  /** ไฟล์ที่เลือกไว้แล้ว */
  fileName: string | null;
  onChoose: (file: File) => void;
  onContinue: () => void;
  onBack: () => void;
};

function ChooseFile({ busy, error, fileName, onChoose, onContinue, onBack }: ChooseFileProps) {
  const picker = useRef<HTMLInputElement>(null);
  const download = () => {
    const link = document.createElement('a');
    link.href = templateUrl;
    link.download = 'product-import.xlsx';
    link.click();
  };
  return (
    <>
      <BackHeading onBack={onBack}>นำเข้าจาก Excel</BackHeading>
      {error && <Notice tone="error">{error}</Notice>}
      <Card>
        <div className={styles.fields}>
          <h2 className={styles.cardTitle}>ใช้ไฟล์ที่ร้านมีอยู่ได้เลย</h2>
          <p>ขอแค่มีชื่อสินค้ากับราคาขาย หัวคอลัมน์ชื่ออะไรก็ได้ เลือกจับคู่ได้ในขั้นถัดไป</p>
          <p className={styles.hint}>
            ไฟล์ .xlsx ไม่เกิน 5 MB และ {count(MAX_PRODUCTS)} แถว
            เลือกไฟล์แล้วยังไม่มีอะไรถูกบันทึกจนกว่าจะกดนำเข้า
          </p>
          <input
            ref={picker}
            type="file"
            hidden
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={({ currentTarget }) => {
              const file = currentTarget.files?.[0];
              // เลือกไฟล์ชื่อเดิมหลังแก้แล้วต้องอ่านใหม่
              currentTarget.value = '';
              if (file) onChoose(file);
            }}
          />
          <Button variant="next" disabled={busy} onClick={() => picker.current?.click()}>
            {busy ? 'กำลังอ่านไฟล์' : fileName ? 'เลือกไฟล์อื่น' : 'เลือกไฟล์ Excel'}
          </Button>
          {fileName && !busy && <Button onClick={onContinue}>ใช้ {fileName} ต่อ</Button>}
        </div>
      </Card>
      <Card>
        <div className={styles.fields}>
          <h2 className={styles.cardTitle}>ยังไม่มีไฟล์</h2>
          <p>ดาวน์โหลดไฟล์ตัวอย่างไปกรอก แล้วกลับมาเลือกไฟล์นั้น</p>
          <Button onClick={download}>ดาวน์โหลดไฟล์ตัวอย่าง</Button>
        </div>
      </Card>
    </>
  );
}

const WHEN_MISSING: Partial<Record<ImportField, string>> = {
  category: 'ถ้าไม่มี สินค้าไม่อยู่ในหมวดใด',
  stock: 'ถ้าไม่มี สินค้าไม่ตัดสต๊อก',
  unit: 'ถ้าไม่มี ใช้ “ชิ้น”',
  vat: 'ถ้าไม่มี สินค้าทุกตัวมี VAT',
};
const isRequired = (field: ImportField) => field === 'name' || field === 'price';

type MapColumnsProps = {
  source: Source;
  sheet: Sheet;
  mapping: Mapping;
  labels: Record<ImportField, string>;
  vatRegistered: boolean;
  onChange: (mapping: Mapping) => void;
  onColumns: (columns: Columns) => void;
  onNext: () => void;
  onBack: () => void;
};

function MapColumns(props: MapColumnsProps) {
  const { source, sheet, mapping, labels, vatRegistered, onChange, onColumns } = props;
  const { headerIndex, columns } = mapping;
  const fields = IMPORT_FIELDS.filter((field) => vatRegistered || field !== 'vat');
  const available = useMemo(() => columnsOf(sheet, headerIndex), [sheet, headerIndex]);
  const rowCount = useMemo(
    () => readRows({ sheet, headerIndex, columns }).length,
    [sheet, headerIndex, columns],
  );
  const missing = fields.filter((field) => isRequired(field) && columns[field] === undefined);
  const priceIsWithoutVat =
    vatRegistered &&
    columns.price !== undefined &&
    isWithoutVat(sheet.rows[headerIndex]?.[columns.price]);
  const problem =
    available.length === 0
      ? 'แผ่นงานนี้ไม่มีข้อมูล เลือกแผ่นงานอื่น'
      : missing.length > 0
        ? `เลือกคอลัมน์ของ${missing.map((field) => labels[field]).join('และ')}ก่อน`
        : rowCount === 0
          ? 'ไม่มีแถวสินค้าใต้หัวตาราง'
          : rowCount > MAX_PRODUCTS
            ? `มี ${count(rowCount)} แถว นำเข้าได้ครั้งละไม่เกิน ${count(MAX_PRODUCTS)} แถว แบ่งไฟล์ก่อน`
            : null;

  return (
    <>
      <BackHeading backTo="เลือกไฟล์" onBack={props.onBack}>
        จับคู่คอลัมน์
      </BackHeading>
      <Notice icon="ok">
        อ่าน <strong>{source.fileName}</strong> ได้ {count(rowCount)} แถว ระบบจับคู่ให้ก่อนจากชื่อหัวคอลัมน์
        ตรวจว่าตัวอย่างตรงกับชื่อช่อง
      </Notice>
      <div className={styles.pair}>
        <SelectField
          label="แผ่นงาน"
          options={source.sheets.map(({ name }, index) => ({ value: String(index), label: name }))}
          value={String(mapping.sheetIndex)}
          onChange={(value) => onChange(mappingOf(source.sheets, Number(value), vatRegistered))}
        />
        <SelectField
          label="หัวตารางอยู่แถวที่"
          options={[
            ...sheet.rows.slice(0, MAX_HEADER_ROWS).map((_, index) => ({
              value: String(index),
              label: String(index + 1),
            })),
            { value: String(NO_HEADER), label: 'ไม่มีหัวตาราง' },
          ]}
          value={String(headerIndex)}
          onChange={(value) => {
            const index = Number(value);
            const guessed = guessColumns(sheet.rows[index], vatRegistered);
            // แถวที่เดาไม่ได้เลยไม่ควรล้างสิ่งที่เลือกไว้แล้ว
            const next = Object.keys(guessed).length > 0 ? guessed : columns;
            onChange({ ...mapping, headerIndex: index, columns: next });
          }}
        />
      </div>
      <Card>
        <ul className={styles.mapping}>
          {fields.map((field) => {
            const column = available.find(({ index }) => index === columns[field]);
            return (
              <li key={field} className={styles.mappedField}>
                <SelectField
                  label={isRequired(field) ? `${labels[field]} (ต้องมี)` : labels[field]}
                  options={[
                    { value: NONE, label: 'ไม่มีในไฟล์' },
                    ...available.map(({ index, label }) => ({ value: String(index), label })),
                  ]}
                  value={column ? String(column.index) : NONE}
                  onChange={(value) =>
                    onColumns(assignColumn(columns, field, value === NONE ? null : Number(value)))
                  }
                />
                <span className={styles.hint}>
                  {column ? `ตัวอย่าง: ${column.samples.join(', ') || 'ว่าง'}` : WHEN_MISSING[field]}
                </span>
              </li>
            );
          })}
        </ul>
      </Card>
      {priceIsWithoutVat && (
        <Notice tone="error">
          คอลัมน์ราคาที่เลือกยังไม่รวม VAT แต่ระบบถือว่ารวมแล้ว ราคาขายจะต่ำไป เลือกคอลัมน์ที่รวม VAT
          หรือแก้ราคาในไฟล์ก่อน เพราะนำเข้าซ้ำแล้วราคาเดิมไม่เปลี่ยน
        </Notice>
      )}
      <footer className={styles.footer}>
        <div className={styles.save}>
          <span>{problem ?? 'ยังไม่มีอะไรถูกบันทึก'}</span>
          <Button variant="next" disabled={problem !== null} onClick={props.onNext}>
            ตรวจรายการ
          </Button>
        </div>
      </footer>
    </>
  );
}

function Total({ value, label, isBad = false }: { value: number; label: string; isBad?: boolean }) {
  return (
    <div data-bad={isBad ? '' : undefined}>
      <dt>{label}</dt>
      <dd>{count(value)}</dd>
    </div>
  );
}

/** สิ่งที่เปลี่ยนตามมานอกจากมีสินค้าเพิ่ม ให้เห็นก่อนกด */
function Effects({ check, vatRegistered }: { check: ImportCheck; vatRegistered: boolean }) {
  const { fresh, newCategories } = check;
  const countOf = (match: (row: FreshRow) => boolean) => fresh.filter(match).length;
  const tracked = countOf(({ values }) => values.trackStock);
  const weighed = countOf(({ values }) => values.sellBy === 'weight');
  const exempt = countOf(({ values }) => values.taxCategory === 'exempt');
  const effects = [
    newCategories.length > 0 &&
      `สร้างหมวดใหม่ ${count(newCategories.length)} หมวด: ${newCategories.join(', ')}`,
    tracked > 0 && `เปิดตัดสต๊อก ${count(tracked)} ตัวที่มียอดคงเหลือ`,
    weighed > 0 && `ขายตามน้ำหนัก ${count(weighed)} ตัว เพราะหน่วยเป็นกิโลกรัม`,
    vatRegistered &&
      `มี VAT ${count(fresh.length - exempt)} ตัว ยกเว้น ${count(exempt)} ตัว ราคาในไฟล์ถือเป็นราคารวม VAT แล้ว`,
  ].filter((effect) => effect !== false);
  if (effects.length === 0) return null;
  return (
    <Card>
      <div className={styles.fields}>
        <h2 className={styles.cardTitle}>สิ่งที่จะเกิดขึ้น</h2>
        <ul className={styles.effects}>
          {effects.map((effect) => (
            <li key={effect}>{effect}</li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

type RowCardProps<Row> = {
  title: string;
  rows: readonly Row[];
  /** จำนวนที่เห็นก่อนกดดูเพิ่ม */
  first?: number;
  note?: string;
  detail: (row: Row) => ReactNode;
  end?: (row: Row) => string;
  onEdit?: ((row: Row) => void) | undefined;
};

/** กดดูเพิ่มครั้งละเท่านี้ ไฟล์ใหญ่จึงไม่ทำให้จอค้าง */
const MORE_ROWS = 200;

function RowCard<Row extends { number: number; text: RowText }>(props: RowCardProps<Row>) {
  const { title, rows, first = 3, note, detail, end, onEdit } = props;
  const [more, setMore] = useState(0);
  if (rows.length === 0) return null;
  const shown = first + more;
  return (
    <Card>
      <div className={styles.fields}>
        <h2 className={styles.cardTitle}>{title}</h2>
        <ul className={styles.rows}>
          {rows.slice(0, shown).map((row) => (
            <li key={row.number} className={styles.row}>
              <span className={styles.name}>
                <strong>
                  แถว {row.number}: {row.text.name.trim() || 'ไม่มีชื่อ'}
                </strong>
                {detail(row)}
              </span>
              {end && <strong className={styles.price}>{end(row)}</strong>}
              {onEdit && (
                <Button size="small" aria-label={`แก้แถว ${row.number}`} onClick={() => onEdit(row)}>
                  แก้
                </Button>
              )}
            </li>
          ))}
        </ul>
        {rows.length > shown && (
          <Button size="small" onClick={() => setMore(more + MORE_ROWS)}>
            ดูเพิ่ม (เหลืออีก {count(rows.length - shown)})
          </Button>
        )}
        {note && <p className={styles.hint}>{note}</p>}
      </div>
    </Card>
  );
}
