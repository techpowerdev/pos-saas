import { Notice } from '../platform/index.ts';

/** ส่งไปแล้วแต่คำตอบไม่กลับมา กดซ้ำได้เพราะชุดเดิมมีรหัสเดิม */
export function UnknownResult() {
  return (
    <Notice tone="error" icon="cloud">
      <strong>ยังไม่รู้ว่านำเข้าสำเร็จหรือไม่</strong>
      <br />
      เน็ตหลุดก่อนได้คำตอบ รายการยังอยู่ครบ กดอีกครั้งได้เลย สินค้าจะไม่ซ้ำ
    </Notice>
  );
}
