import { useEffect, useRef, useState } from 'react';
import { Notice } from '../platform/index.ts';
import { type CameraProblem, startCamera } from './camera.ts';
import styles from './sale.module.css';
import type { CameraMode } from './scan.ts';

const PROBLEM_TEXTS: Record<CameraProblem, string> = {
  unsupported:
    'เบราว์เซอร์นี้สแกนด้วยกล้องไม่ได้ ใช้ Chrome บน Android หรือต่อเครื่องสแกน ระหว่างนี้ค้นหาหรือแตะสินค้าได้ตามปกติ',
  denied: 'แอปยังไม่ได้รับอนุญาตให้ใช้กล้อง เปิดสิทธิ์กล้องของเว็บนี้ในการตั้งค่าเบราว์เซอร์ แล้วกดสแกนอีกครั้ง บิลยังอยู่ครบ',
  unavailable: 'เปิดกล้องไม่ได้ ปิดแอปอื่นที่ใช้กล้องอยู่ แล้วกดสแกนอีกครั้ง บิลยังอยู่ครบ',
};

/** ภาพจากกล้องพร้อมกรอบวางบาร์โค้ด กล้องปิดเมื่อออกจากหน้านี้ */
export function CameraPanel(props: { mode: CameraMode; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<CameraProblem | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  useEffect(() => {
    if (!video.current) return;
    return startCamera(video.current, {
      onCode: (code) => latest.current.onCode(code),
      onProblem: setProblem,
      mode: () => latest.current.mode,
    });
  }, []);

  if (problem) return <Notice tone="error">{PROBLEM_TEXTS[problem]}</Notice>;
  return (
    <>
      <div className={styles.camera}>
        <video ref={video} muted playsInline aria-label="ภาพจากกล้อง" />
        <div className={styles.cameraFrame} />
      </div>
      <p className={styles.cameraHint}>วางบาร์โค้ดให้อยู่ในกรอบ สแกนต่อเนื่องได้ ของเดิมจะเพิ่มจำนวนให้</p>
    </>
  );
}
