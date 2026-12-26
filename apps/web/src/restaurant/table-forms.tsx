import { createTablesSchema, type DiningTable, type NewDiningTable } from '@pos/core';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Button, TextField } from '../platform/index.ts';
import { nextTableNumber, tableNames } from './table-names.ts';
import styles from './tables.module.css';
import type { TableValues } from './tables-client.ts';

type FormProps<Values> = {
  busy: boolean;
  notice: ReactNode;
  onSubmit: (values: Values) => void;
};

const DEFAULT_PREFIX = 'โต๊ะ';
const digits = (text: string) => text.replace(/\D/g, '').slice(0, 4);
const zoneOf = (text: string) => text.trim() || null;

type AddTablesFormProps = FormProps<NewDiningTable[]> & { tables: readonly DiningTable[] };

/** เพิ่มเป็นช่วง โต๊ะเดียว หรือโต๊ะที่มีแต่ชื่อ */
export function AddTablesForm({ tables, busy, notice, onSubmit }: AddTablesFormProps) {
  const [prefix, setPrefix] = useState(DEFAULT_PREFIX);
  const [first, setFirst] = useState(() =>
    String(
      nextTableNumber(
        DEFAULT_PREFIX,
        tables.map(({ name }) => name),
      ),
    ),
  );
  const [last, setLast] = useState('');
  const [zone, setZone] = useState('');
  /** ชื่อเดิมได้รหัสเดิม ส่งซ้ำหลังคำตอบหายจึงไม่ได้โต๊ะซ้ำ */
  const ids = useRef(new Map<string, string>());
  const idOf = (name: string) => {
    const id = ids.current.get(name) ?? crypto.randomUUID();
    ids.current.set(name, id);
    return id;
  };

  const names = tableNames({ prefix, first, last });
  const problem = typeof names === 'string' ? names : problemOf(names, zone);
  const added = typeof names === 'string' ? [] : names;

  return (
    <form
      className={styles.stack}
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (busy || problem) return;
        onSubmit(added.map((name) => ({ id: idOf(name), name, zone: zoneOf(zone) })));
      }}
    >
      <TextField
        label="ชื่อขึ้นต้น"
        maxLength={40}
        autoComplete="off"
        disabled={busy}
        value={prefix}
        onChange={(event) => setPrefix(event.target.value)}
      />
      <div className={styles.range}>
        <TextField
          label="เลขแรก"
          inputMode="numeric"
          autoComplete="off"
          disabled={busy}
          value={first}
          onChange={(event) => setFirst(digits(event.target.value))}
        />
        <TextField
          label="เลขสุดท้าย"
          inputMode="numeric"
          autoComplete="off"
          disabled={busy}
          value={last}
          onChange={(event) => setLast(digits(event.target.value))}
        />
      </div>
      <TextField
        label="โซน"
        hint="ไม่ใส่ก็ได้ เช่น ในร้าน, สวน"
        maxLength={40}
        autoComplete="off"
        disabled={busy}
        value={zone}
        onChange={(event) => setZone(event.target.value)}
      />
      <p role="status" className={styles.detail}>
        {problem ?? summaryOf(added)}
      </p>
      {notice}
      <Button type="submit" variant="next" disabled={busy || problem !== null}>
        {busy ? 'กำลังบันทึก' : problem ? 'เพิ่มโต๊ะ' : `เพิ่ม ${added.length} โต๊ะ`}
      </Button>
    </form>
  );
}

const summaryOf = (names: readonly string[]) =>
  names.length > 1 ? `ได้ ${names[0]} ถึง ${names.at(-1)}` : `ได้ ${names[0]}`;

/** ข้อความแรกจากกติกาเดียวกับเซิร์ฟเวอร์ */
function problemOf(names: readonly string[], zone: string): string | null {
  const id = crypto.randomUUID();
  for (const name of names) {
    const result = createTablesSchema.safeParse({ tables: [{ id, name, zone: zoneOf(zone) }] });
    if (!result.success) return result.error.issues[0]?.message ?? 'ชื่อโต๊ะใช้ไม่ได้';
  }
  return null;
}

type EditTableFormProps = FormProps<TableValues> & { table: DiningTable };

export function EditTableForm({ table, busy, notice, onSubmit }: EditTableFormProps) {
  const [name, setName] = useState(table.name);
  const [zone, setZone] = useState(table.zone ?? '');
  const problem = problemOf([name], zone);
  return (
    <form
      className={styles.stack}
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!busy && !problem) onSubmit({ name: name.trim(), zone: zoneOf(zone) });
      }}
    >
      <TextField
        label="ชื่อโต๊ะ"
        maxLength={40}
        autoComplete="off"
        disabled={busy}
        value={name}
        error={problem ?? undefined}
        onChange={(event) => setName(event.target.value)}
      />
      <TextField
        label="โซน"
        hint="ไม่ใส่ก็ได้"
        maxLength={40}
        autoComplete="off"
        disabled={busy}
        value={zone}
        onChange={(event) => setZone(event.target.value)}
      />
      {notice}
      <Button type="submit" variant="next" disabled={busy || problem !== null}>
        {busy ? 'กำลังบันทึก' : 'บันทึก'}
      </Button>
    </form>
  );
}
