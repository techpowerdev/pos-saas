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

/** รับรหัสจากเครื่องสแกนไม่ว่าโฟกัสอยู่ที่ไหน และคืนค่าเดิมให้ช่องที่ตัวเลขหลุดเข้าไป */
export function useScanner(onScan: (code: string) => void): void {
  const latest = useRef(onScan);
  useEffect(() => {
    latest.current = onScan;
  });
  useEffect(() => {
    const reader = createKeyReader();
    let before: ReturnType<typeof focusedField> = null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Shift' && reader.startsAt(event.timeStamp)) before = focusedField();
      const code = reader.press(event, event.timeStamp);
      if (code === null) return;
      // Enter ที่ต่อท้ายรหัสต้องไม่กดปุ่มหรือส่งฟอร์มที่โฟกัสอยู่
      event.preventDefault();
      event.stopImmediatePropagation();
      if (before) restore(before);
      latest.current(code);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);
}
