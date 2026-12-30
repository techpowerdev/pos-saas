import {
  type CatalogProduct,
  parseQuantity,
  STOCK_KINDS,
  type StockKind,
  stockDelta,
} from '@pos/core';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  Button,
  ChoiceGroup,
  Dialog,
  formatQuantity,
  Notice,
  TextField,
} from '../platform/index.ts';
import { TimeCheck } from '../selling/index.ts';
import { recordTime } from '../sync/index.ts';
import styles from './catalog.module.css';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import { quantityError } from './draft.ts';
import { KIND_NAMES } from './stock-text.ts';
import { hasTables, type StockSource, saveStockChange } from './stock-worker.ts';
import { useTask } from './use-task.ts';

type StockDialogProps = {
  product: CatalogProduct;
  /** `null` คือยังไม่รู้ยอด */
  onHandMilli: number | null;
  source: StockSource;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  /** ยอดใหม่จากเซิร์ฟเวอร์ `null` คือใช้ยอดในเครื่อง */
  onSaved: (message: string, onHandMilli: number | null) => void;
  onClose: () => void;
};

type Attempt = { key: string; id: string; occurredAt: string; approvedBy: string | null };

const LABELS: Record<StockKind, string> = {
  receive: 'รับเข้ามาเท่าไร',
  waste: 'เสียไปเท่าไร',
  own_use: 'ใช้ไปเท่าไร',
  count: 'นับได้จริงเท่าไร',
};

/** บันทึกรับเข้า ของเสีย ใช้เอง หรือนับใหม่ของสินค้าหนึ่งตัว */
export function StockDialog(props: StockDialogProps) {
  const { product, onHandMilli, source, client, onSaved, onClose } = props;
  const { sellBy, unitName, name } = product;
  const [kind, setKind] = useState<StockKind>('receive');
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState<string>();
  /** ส่งไปแล้วไม่รู้ผล เปลี่ยนค่าไม่ได้ ไม่งั้นอาจได้สองรายการ */
  const [unconfirmed, setUnconfirmed] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const { busy, error, run } = useTask(props.messageOf);
  const [withTables, setWithTables] = useState(false);
  const isCount = kind === 'count';
  // biome-ignore lint/correctness/useExhaustiveDependencies: ถามครั้งเดียวต่อการเลือกนับ `source` เปลี่ยนทุกครั้งที่วาด
  useEffect(() => {
    if (isCount) void hasTables(source, client).then(setWithTables);
  }, [isCount]);

  const qtyMilli = parseQuantity(text, sellBy);
  const worker = source.type === 'device' ? source.worker : null;
  const needsOwner = kind === 'count' && worker?.role === 'cashier';
  const after = afterChange(kind, qtyMilli, onHandMilli);
  const change =
    onHandMilli !== null && after !== null
      ? `จาก ${formatQuantity(onHandMilli)} เป็น ${formatQuantity(after)}`
      : '';
  const locked = busy || unconfirmed;

  const save = () => {
    if (qtyMilli === null || (kind !== 'count' && qtyMilli === 0)) {
      setInvalid(qtyMilli === 0 ? 'ใส่จำนวนมากกว่า 0' : quantityError(sellBy));
      return;
    }
    run(async () => {
      const key = `${kind}/${qtyMilli}`;
      if (attempt.current?.key !== key) {
        // เวลาที่นับคือเวลาที่กดบันทึก ไม่ใช่เวลาที่เจ้าของใส่ PIN เสร็จ
        const occurredAt = recordTime();
        // หน้าถามเวลาขึ้นทับ แล้วกดบันทึกใหม่ได้
        if (!occurredAt) return;
        const approvedBy = needsOwner
          ? await worker.askOwner(`นับใหม่ ${name} ${change || `ได้ ${text}`} ${unitName}`)
          : null;
        if (needsOwner && !approvedBy) return;
        attempt.current = { key, id: crypto.randomUUID(), occurredAt, approvedBy };
      }
      try {
        const productId = product.id;
        const saved = await saveStockChange(source, client, attempt.current, {
          kind,
          productId,
          qtyMilli,
        });
        const now = saved?.onHandMilli ?? after;
        const done = saved?.superseded
          ? 'ยอดไม่เปลี่ยน เพราะมีการนับที่ใหม่กว่าแล้ว'
          : `บันทึก${KIND_NAMES[kind]}แล้ว`;
        onSaved(
          now === null ? done : `${done} เหลือ ${formatQuantity(now)} ${unitName}`,
          saved?.onHandMilli ?? null,
        );
      } catch (caught) {
        if (codeOf(caught) === 'offline') setUnconfirmed(true);
        throw caught;
      }
    });
  };

  return (
    <Dialog title={`ปรับสต๊อก ${name}`} onClose={onClose}>
      <form
        className={styles.form}
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          save();
        }}
      >
        <ChoiceGroup
          label="เรื่องอะไร"
          options={STOCK_KINDS.map((value) => ({ value, label: KIND_NAMES[value] }))}
          value={kind}
          onChange={(next) => {
            if (!locked) setKind(next);
          }}
        />
        <TextField
          label={LABELS[kind]}
          inputMode={sellBy === 'piece' ? 'numeric' : 'decimal'}
          autoComplete="off"
          autoFocus
          suffix={unitName}
          disabled={locked}
          value={text}
          error={invalid}
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(undefined);
          }}
        />
        {isCount && withTables && (
          <p className={styles.hint}>ของที่โต๊ะสั่งแล้ว ไม่ต้องนับรวม แม้ยังไม่ได้เสิร์ฟ</p>
        )}
        {needsOwner && <p className={styles.hint}>เรื่องนี้ต้องให้เจ้าของใส่ PIN</p>}
        {error && (
          <Notice tone="error">
            {error}
            {unconfirmed && ' อาจบันทึกไปแล้ว กดอีกครั้งได้ จะไม่บันทึกซ้ำ'}
          </Notice>
        )}
        <Button type="submit" variant="next" disabled={busy}>
          {busy ? 'กำลังบันทึก' : `บันทึก ${change}`.trim()}
        </Button>
      </form>
      <TimeCheck />
    </Dialog>
  );
}

function afterChange(
  kind: StockKind,
  qtyMilli: number | null,
  onHandMilli: number | null,
): number | null {
  if (qtyMilli === null) return null;
  const delta = stockDelta({ kind, qtyMilli });
  if (delta === null) return qtyMilli;
  return onHandMilli === null ? null : onHandMilli + delta;
}
