import { correction, generate } from 'lean-qr';
import { useMemo } from 'react';
import styles from './qr-code.module.css';

/** ขอบว่างรอบภาพที่มาตรฐานกำหนด หน่วยเป็นจุดของ QR ถ้าแคบกว่านี้บางแอปหาภาพไม่เจอ */
const QUIET_ZONE = 4;

type QrCodeProps = {
  text: string;
  /** บอกโปรแกรมอ่านจอว่า QR นี้ใช้ทำอะไร */
  label: string;
};

/** ดำบนขาวเสมอ ตั้งความกว้างด้วย `--qr-size` ที่ชิ้นส่วนที่ครอบ */
export function QrCode({ text, label }: QrCodeProps) {
  const { path, size } = useMemo(() => {
    const code = generate(text, { minCorrectionLevel: correction.M });
    let path = '';
    for (let y = 0; y < code.size; y += 1) {
      for (let x = 0; x < code.size; x += 1) {
        if (code.get(x, y)) path += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`;
      }
    }
    return { path, size: code.size + QUIET_ZONE * 2 };
  }, [text]);
  return (
    <svg
      className={styles.qr}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
    >
      <path d={path} />
    </svg>
  );
}
