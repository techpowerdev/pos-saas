import { useEffect, useRef } from 'react';
import { createKeyReader } from './scan.ts';

type Field = HTMLInputElement | HTMLTextAreaElement;

const focusedField = (): { field: Field; value: string } | null => {
  const field = document.activeElement;
  return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    ? { field, value: field.value }
    : null;
};

/** React ฟัง event `input` และเทียบกับค่าที่ตั้งผ่าน setter ของตัวเอง จึงต้องใช้ setter ของเบราว์เซอร์ */
function restore({ field, value }: { field: Field; value: string }): void {
  const prototype = Object.getPrototypeOf(field) as object;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

type ScannerEvents = {
  onScan: (code: string) => void;
  /** รหัสมาไม่ครบ ต้องสแกนใหม่ */
  onIncomplete: () => void;
};

/** ใช้ในหน้าที่ไม่รับสินค้า รหัสและ Enter จากเครื่องสแกนจึงไม่ไปลงช่องหรือกดปุ่ม */
export const ignoreScan: ScannerEvents = { onScan: () => {}, onIncomplete: () => {} };

/** รับรหัสจากเครื่องสแกนไม่ว่าโฟกัสอยู่ที่ไหน และคืนค่าเดิมให้ช่องที่ตัวเลขหลุดเข้าไป */
export function useScanner(events: ScannerEvents): void {
  const latest = useRef(events);
  useEffect(() => {
    latest.current = events;
  });
  useEffect(() => {
    const reader = createKeyReader();
    let before: ReturnType<typeof focusedField> = null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const field = focusedField();
      const inField = field !== null;
      if (event.key !== 'Shift' && reader.isNew(event.timeStamp, inField)) before = field;
      const result = reader.press(event, event.timeStamp, inField);
      if (result === null) return;
      // Enter ที่ต่อท้ายรหัสต้องไม่กดปุ่มหรือส่งฟอร์มที่โฟกัสอยู่
      event.preventDefault();
      event.stopImmediatePropagation();
      if (result === 'ignore') return;
      if (before) restore(before);
      if (result === 'incomplete') latest.current.onIncomplete();
      else latest.current.onScan(result.code);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);
}
