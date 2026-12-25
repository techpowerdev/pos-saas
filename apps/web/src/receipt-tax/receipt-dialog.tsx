import { composeReceipt, composeRefundSlip, receiptText } from '@pos/core';
import { useEffect, useState } from 'react';
import { Button, ChoiceGroup, Dialog, Notice } from '../platform/index.ts';
import { type DeviceDatabase, readReceiptSource, readRefundSlipSource } from '../sync/index.ts';
import { drawReceipt, type Paper } from './draw-receipt.ts';
import styles from './receipt.module.css';

const PAPERS = [
  { value: '58', label: '58 มม.' },
  { value: '80', label: '80 มม.' },
] as const satisfies { value: Paper; label: string }[];

const DOCUMENTS = {
  receipt: {
    title: 'ใบเสร็จ',
    failed: 'เปิดใบเสร็จไม่ได้ แต่บิลนี้บันทึกแล้ว ไม่ต้องขายซ้ำ',
    compose: async (database: DeviceDatabase, opId: string) =>
      composeReceipt(await readReceiptSource(database, opId)),
  },
  refund: {
    title: 'ใบคืนเงิน',
    failed: 'เปิดใบคืนเงินไม่ได้ แต่การคืนเงินนี้บันทึกแล้ว ไม่ต้องคืนซ้ำ',
    compose: async (database: DeviceDatabase, opId: string) =>
      composeRefundSlip(await readRefundSlipSource(database, opId)),
  },
};

type Drawn = { paper: Paper; bands: ImageData[]; texts: string[] };

/** ใช้ canvas เพราะเป็นภาพชุดเดียวกับที่จะส่งไปเครื่องพิมพ์ */
function Band({ image }: { image: ImageData }) {
  return (
    <canvas
      ref={(canvas) => {
        canvas?.getContext('2d')?.putImageData(image, 0, 0);
      }}
      width={image.width}
      height={image.height}
    />
  );
}

type ReceiptDialogProps = {
  database: DeviceDatabase;
  kind?: keyof typeof DOCUMENTS;
  /** รหัสงานของบิลที่ปิดแล้ว หรือของใบคืนเงิน */
  opId: string;
  /** มีการสแกนขณะเปิดอยู่ สินค้านั้นยังไม่ได้ใส่บิล */
  wasScanned?: boolean;
  onClose: () => void;
};

/** ดูเอกสารที่บันทึกแล้ว เปิดไม่ได้ก็ไม่กระทบบิลหรือการคืนเงิน */
export function ReceiptDialog(props: ReceiptDialogProps) {
  const { database, kind = 'receipt', opId, wasScanned = false, onClose } = props;
  const { failed } = DOCUMENTS[kind];
  const title = database.isPractice ? 'บิลทดสอบ' : DOCUMENTS[kind].title;
  const [paper, setPaper] = useState<Paper>('58');
  const [drawn, setDrawn] = useState<Drawn | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` คือการกดลองอีกครั้ง
  useEffect(() => {
    let isCurrent = true;
    const draw = async (): Promise<Drawn> => {
      const lines = await DOCUMENTS[kind].compose(database, opId);
      return { paper, bands: await drawReceipt(lines, paper), texts: receiptText(lines) };
    };
    draw().then(
      (result) => isCurrent && setDrawn(result),
      () => isCurrent && setDrawn('failed'),
    );
    return () => {
      isCurrent = false;
    };
  }, [database, kind, opId, paper, attempt]);

  return (
    <Dialog title={title} guardBehind onClose={onClose}>
      {wasScanned && <Notice tone="error">สินค้าที่สแกนยังไม่ได้ใส่บิล ปิดใบเสร็จแล้วสแกนอีกครั้ง</Notice>}
      <ChoiceGroup
        label="ความกว้างกระดาษ"
        hideLabel
        options={PAPERS}
        value={paper}
        onChange={setPaper}
      />
      {drawn === 'failed' && (
        <>
          <Notice tone="error">{failed}</Notice>
          <Button
            onClick={() => {
              setDrawn(null);
              setAttempt(attempt + 1);
            }}
          >
            ลองอีกครั้ง
          </Button>
        </>
      )}
      {drawn === null && <p role="status">กำลังเปิด{title}</p>}
      {drawn !== null && drawn !== 'failed' && (
        <section className={styles.desk} aria-label={`ตัวอย่าง${title}`}>
          <ul className={styles.srOnly}>
            {drawn.texts.map((text, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: ข้อความซ้ำกันได้และไม่สลับที่
              <li key={index}>{text}</li>
            ))}
          </ul>
          <div className={styles.paper} data-paper={drawn.paper} aria-hidden="true">
            {drawn.bands.map((image, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: ช่วงของภาพเดียวกันไม่สลับที่
              <Band key={index} image={image} />
            ))}
          </div>
        </section>
      )}
    </Dialog>
  );
}
