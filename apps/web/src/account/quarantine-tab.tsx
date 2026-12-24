import { quarantinePageSchema } from '@pos/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type OwnerConnection, QuarantinePage } from '../sync/index.ts';
import { ApiError, api, messageOf } from './api.ts';

type QuarantineTabProps = { onEnded: () => void; onCount: (count: number) => void };

/** หน้าบิลที่ต้องตรวจ ถ้าสิทธิ์เจ้าของหมดอายุให้หน้าหลักพากลับไปเข้าใช้ใหม่ */
export function QuarantineTab({ onEnded, onCount }: QuarantineTabProps) {
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });
  const connection = useMemo<OwnerConnection>(
    () => ({
      messageOf,
      request: async (...args) => {
        try {
          return await api.request(...args);
        } catch (error) {
          const code = error instanceof ApiError ? error.code : null;
          if (code === 'owner_required' || code === 'device_revoked') ended.current();
          throw error;
        }
      },
    }),
    [],
  );
  return <QuarantinePage connection={connection} onCount={onCount} />;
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
