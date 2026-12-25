import { CASH_DENOMINATIONS, type CashDenomination, sumCash } from '@pos/core';
import { type ReactNode, useState } from 'react';
import {
  Button,
  Card,
  Dialog,
  formatBaht,
  formatPrice,
  IconButton,
  Notice,
} from '../platform/index.ts';
import styles from './shift.module.css';

export type CashCounts = Readonly<Partial<Record<CashDenomination, number>>>;

const MAX_PIECES = 9999;
const SMALLEST_NOTE = 2000;

const nameOf = (satang: number) => ({
  kind: satang >= SMALLEST_NOTE ? 'ธนบัตร' : 'เหรียญ',
  baht: satang >= 100 ? (satang / 100).toLocaleString('en') : formatBaht(satang),
});

/** `null` คือไม่รับสิ่งที่พิมพ์ */
function parsePieces(text: string): number | null {
  if (!/^\d*$/.test(text)) return null;
  const pieces = Number(text);
  return pieces > MAX_PIECES ? null : pieces;
}

type CountPageProps = {
  counts: CashCounts;
  onChange: (counts: CashCounts) => void;
  isBusy: boolean;
  error: string | null;
  /** รายการเงินเข้า-ออก บนมือถืออยู่เหนือช่องนับ จึงหาเจอโดยไม่ต้องเลื่อน */
  movements: ReactNode;
  onConfirm: (countedSatang: number) => void;
};

/** ไม่แสดงยอดที่ควรมีหรือยอดขาย คนนับจึงไม่ปรับตัวเลขให้ตรง */
export function CountPage(props: CountPageProps) {
  const { counts, onChange, isBusy, error, movements, onConfirm } = props;
  const [isAskingZero, setAskingZero] = useState(false);
  const countedSatang = sumCash(counts);
  return (
    <div className={`${styles.columns} ${styles.counting}`}>
      {movements}
      <Card>
        <h1>นับเงินในลิ้นชัก</h1>
        <ul className={styles.cash}>
          {CASH_DENOMINATIONS.map((satang) => (
            <Row
              key={satang}
              satang={satang}
              pieces={counts[satang] ?? 0}
              onChange={(pieces) => onChange({ ...counts, [satang]: pieces })}
            />
          ))}
        </ul>
      </Card>
      <Card>
        <div className={styles.side}>
          <div className={styles.counted}>
            <span>นับได้ทั้งหมด</span>
            <output aria-label="นับได้ทั้งหมด">{formatBaht(countedSatang)}</output>
          </div>
          <Notice icon="lock">ยอดที่ควรมีจะแสดงหลังยืนยันการนับ</Notice>
          {error && <Notice tone="error">{error}</Notice>}
          <Button
            variant="next"
            disabled={isBusy}
            onClick={() => (countedSatang === 0 ? setAskingZero(true) : onConfirm(countedSatang))}
          >
            ยืนยันยอดที่นับ
          </Button>
        </div>
      </Card>
      {isAskingZero && (
        <Dialog title="ไม่มีเงินในลิ้นชัก?" guardBehind onClose={() => setAskingZero(false)}>
          <p>ยังไม่ได้ใส่จำนวนธนบัตรหรือเหรียญ ถ้าลิ้นชักว่างจริงให้ยืนยันยอด 0.00</p>
          <Button onClick={() => setAskingZero(false)}>กลับไปนับ</Button>
          <Button
            onClick={() => {
              setAskingZero(false);
              onConfirm(0);
            }}
          >
            ยืนยันว่าไม่มีเงิน
          </Button>
        </Dialog>
      )}
    </div>
  );
}

type RowProps = { satang: number; pieces: number; onChange: (pieces: number) => void };

function Row({ satang, pieces, onChange }: RowProps) {
  const { kind, baht } = nameOf(satang);
  const name = `${kind} ${baht} บาท`;
  return (
    <li>
      <span>
        <strong>{baht}</strong>
        <small>{kind}</small>
      </span>
      <div className={styles.pieces}>
        <IconButton
          icon="minus"
          size="small"
          label={`ลดจำนวน ${name}`}
          disabled={pieces === 0}
          onClick={() => onChange(pieces - 1)}
        />
        <input
          aria-label={`จำนวน ${name}`}
          inputMode="numeric"
          autoComplete="off"
          // เลข 0 ที่พิมพ์ทับไม่ได้ทำให้ต้องลบก่อนทุกช่อง
          placeholder="0"
          value={pieces === 0 ? '' : pieces}
          onChange={(event) => {
            const next = parsePieces(event.target.value);
            if (next !== null) onChange(next);
          }}
        />
        <IconButton
          icon="plus"
          size="small"
          label={`เพิ่มจำนวน ${name}`}
          disabled={pieces === MAX_PIECES}
          onClick={() => onChange(pieces + 1)}
        />
      </div>
      <strong>{formatPrice(satang * pieces)}</strong>
    </li>
  );
}
