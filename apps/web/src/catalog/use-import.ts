import type { ProductImport } from '@pos/core';
import { useState } from 'react';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import { useTask } from './use-task.ts';

/** ชุดที่ส่งไปแล้วแต่ยังไม่รู้ผล ต้องส่งชุดเดิมซ้ำ และจอต้องตรงกับชุดนั้น */
export type PendingImport<Shown> = { batch: ProductImport; shown: Shown };

/** เซิร์ฟเวอร์ตอบแบบนี้เมื่อยังไม่ได้บันทึกชุดนี้แน่นอน */
const NOT_SAVED = new Set(['import_conflict', 'catalog_full', 'bad_request']);

type ImportTask<Shown> = {
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  /** โหลดรายการสินค้าล่าสุด */
  reload: () => Promise<void>;
  onSaved: (sent: PendingImport<Shown>) => void;
};

/** นำเข้าทั้งชุด ถ้าเน็ตหลุดก่อนได้คำตอบจะเก็บชุดนั้นไว้ให้ส่งซ้ำ */
export function useImport<Shown>({ client, messageOf, reload, onSaved }: ImportTask<Shown>) {
  const [pending, setPending] = useState<PendingImport<Shown> | null>(null);
  const task = useTask(messageOf);

  const send = (sending: PendingImport<Shown>) => {
    const wasUnknown = pending !== null;
    setPending(sending);
    task.run(async () => {
      try {
        await client.importProducts(sending.batch);
      } catch (caught) {
        const code = codeOf(caught);
        const isUnknown = code === 'offline' || (wasUnknown && !NOT_SAVED.has(code ?? ''));
        if (code === 'import_conflict' || code === 'catalog_full') await reload();
        if (!isUnknown) setPending(null);
        throw caught;
      }
      onSaved(sending);
      setPending(null);
      await reload();
    });
  };
  return { ...task, pending, isUnknown: pending !== null && !task.busy, send };
}
