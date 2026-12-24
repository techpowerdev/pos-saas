import { Button, Notice } from '../platform/index.ts';

type DatabaseOpeningProps = {
  failed: boolean;
  onRetry: () => void;
  /** สิ่งที่กำลังจะเปิด */
  what: string;
};

/** ระหว่างรอฐานข้อมูลของเครื่อง หรือเมื่อเปิดไม่ได้ */
export function DatabaseOpening({ failed, onRetry, what }: DatabaseOpeningProps) {
  if (!failed) return <p role="status">กำลังเปิด{what}</p>;
  return (
    <>
      <Notice tone="error">เปิดข้อมูลในเครื่องไม่ได้ ลองใหม่อีกครั้ง อย่าลบแอปหรือล้างข้อมูล</Notice>
      <Button onClick={onRetry}>ลองใหม่</Button>
    </>
  );
}
