import { quarantinePageSchema } from '@pos/core';
import { useEffect, useState } from 'react';
import { QuarantinePage } from '../sync/index.ts';
import { api } from './api.ts';
import { useOwnerConnection } from './owner-connection.ts';

type QuarantineTabProps = { onEnded: () => void; onCount: (count: number) => void };

export function QuarantineTab({ onEnded, onCount }: QuarantineTabProps) {
  return <QuarantinePage connection={useOwnerConnection(onEnded)} onCount={onCount} />;
}

/** จำนวนที่ต้องตรวจสำหรับเมนู อ่านครั้งแรกตอนเปิด หลังจากนั้นหน้าบิลที่ต้องตรวจเป็นคนบอก */
export function useQuarantineCount(online: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!online) return;
    let isCurrent = true;
    api
      .request(quarantinePageSchema, 'GET', '/v1/sync/quarantine')
      .then((page) => {
        if (isCurrent) setCount(page.billCount + page.otherCount);
      })
      // หน้าที่เปิดอยู่บอกปัญหาการเชื่อมต่อเอง
      .catch(() => {});
    return () => {
      isCurrent = false;
    };
  }, [online]);
  return { count, setCount };
}
