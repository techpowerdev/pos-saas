import { type CSSProperties, useEffect, useState, useSyncExternalStore } from 'react';

const PHONE = '(max-width: 599.98px)';

function watchWidth(onChange: () => void): () => void {
  const query = window.matchMedia(PHONE);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** จอกว้างไม่ถึง 600 px ใช้เมื่อลำดับของปุ่มต่างจากจอกว้าง ถ้าต่างแค่หน้าตาให้ใช้ CSS */
export const usePhone = (): boolean =>
  useSyncExternalStore(watchWidth, () => window.matchMedia(PHONE).matches);

/** แป้นพิมพ์เตี้ยกว่านี้ไม่มี ส่วนแถบที่อยู่ของเบราว์เซอร์สูงไม่ถึง */
const KEYBOARD_MIN_PX = 120;

function frameAboveKeyboard(): CSSProperties | undefined {
  const viewport = window.visualViewport;
  // ผู้ใช้ซูมจออยู่ก็ทำให้ส่วนที่เห็นเล็กลง
  if (viewport?.scale !== 1) return undefined;
  const { height, offsetTop } = viewport;
  if (window.innerHeight - height < KEYBOARD_MIN_PX) return undefined;
  return { position: 'fixed', inset: `${offsetTop}px 0 auto`, height };
}

/** แป้นพิมพ์ของมือถือทับหน้าเว็บโดยหน้าไม่หดตาม ช่องที่อยู่ล่างจอจึงต้องย้ายขึ้นมาเหนือแป้นเอง */
export function useKeyboardFrame(isTyping: boolean): CSSProperties | undefined {
  const [frame, setFrame] = useState<CSSProperties>();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!isTyping || !viewport) return;
    const update = () => setFrame(frameAboveKeyboard());
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      setFrame(undefined);
    };
  }, [isTyping]);
  return frame;
}
