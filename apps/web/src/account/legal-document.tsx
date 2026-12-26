import type { LegalEdition } from '@pos/core';
import { useMemo, useState } from 'react';
import { Button, Dialog, dateText } from '../platform/index.ts';
import styles from './legal.module.css';
import { type Block, parseLegalText, type Span } from './legal-text.ts';

export const LEGAL_DOCUMENTS = [
  ['terms', 'ข้อตกลงการใช้งาน'],
  ['dataProcessing', 'ข้อตกลงประมวลผลข้อมูล'],
  ['privacy', 'นโยบายความเป็นส่วนตัว'],
] as const;
export type LegalDocumentKey = (typeof LEGAL_DOCUMENTS)[number][0];

/* biome-ignore-start lint/suspicious/noArrayIndexKey: ข้อความไม่เปลี่ยนลำดับ */
function Spans({ content }: { content: Span[] }) {
  return content.map(({ text, isBold }, index) =>
    isBold ? <strong key={index}>{text}</strong> : <span key={index}>{text}</span>,
  );
}

function LegalBlock({ block }: { block: Block }) {
  switch (block.type) {
    case 'heading': {
      const Heading = block.level <= 2 ? 'h3' : 'h4';
      return (
        <Heading>
          <Spans content={block.content} />
        </Heading>
      );
    }
    case 'paragraph':
      return (
        <p>
          <Spans content={block.content} />
        </p>
      );
    case 'list':
      return (
        <ul>
          {block.items.map((item, row) => (
            <li key={row}>
              <Spans content={item} />
            </li>
          ))}
        </ul>
      );
    case 'table': {
      const labels = block.header.map((cell) => cell.map((span) => span.text).join(''));
      return (
        <table>
          <thead>
            <tr>
              {block.header.map((cell, column) => (
                <th key={column} scope="col">
                  <Spans content={cell} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, line) => (
              <tr key={line}>
                {row.map((cell, column) => (
                  <td key={column} data-label={labels[column]}>
                    <Spans content={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
  }
}

/** แสดงเป็นชิ้นส่วนของ React เท่านั้น ข้อความที่วางมาจึงสั่งรันอะไรไม่ได้ */
function LegalText({ text }: { text: string }) {
  const blocks = useMemo(() => parseLegalText(text), [text]);
  return (
    <div className={styles.text}>
      {blocks.map((block, index) => (
        <LegalBlock key={index} block={block} />
      ))}
    </div>
  );
}
/* biome-ignore-end lint/suspicious/noArrayIndexKey: ข้อความไม่เปลี่ยนลำดับ */

type LegalLinksProps = {
  edition: LegalEdition;
  /** ไม่ใส่คือครบทุกเอกสาร */
  only?: LegalDocumentKey;
};

/** เปิดอ่านในหน้าต่างซ้อน ข้อมูลที่กรอกค้างไว้ในหน้าเดิมจึงไม่หาย */
export function LegalLinks({ edition, only }: LegalLinksProps) {
  const [open, setOpen] = useState<(typeof LEGAL_DOCUMENTS)[number] | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <ul className={styles.links}>
        {LEGAL_DOCUMENTS.filter(([key]) => !only || key === only).map((document) => (
          <li key={document[0]}>
            <button type="button" className={styles.link} onClick={() => setOpen(document)}>
              {document[1]}
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <Dialog title={open[1]} guardBehind onClose={close}>
          <p className={styles.edition}>
            ฉบับที่ {edition.edition} เริ่มใช้ {dateText(edition.effectiveOn)}
          </p>
          <LegalText text={edition[open[0]]} />
          <Button onClick={close}>กลับ</Button>
        </Dialog>
      )}
    </>
  );
}
