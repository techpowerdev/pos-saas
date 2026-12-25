type Tap = Pick<MouseEvent, 'clientX' | 'clientY' | 'timeStamp'>;

const REPEAT_MS = 500;
const REPEAT_DISTANCE_PX = 48;
/** เครื่องที่ช้าอาจส่งการแตะมาหลังเวลาจริง จึงดักไว้นานกว่าแล้วตัดสินจากเวลาที่แตะ */
const LISTEN_MS = 2000;

/** การแตะครั้งที่สองของนิ้วเดิม แตะที่อื่นหรือช้ากว่านี้คือตั้งใจกดปุ่มใหม่ */
const isRepeat = (first: Tap, next: Tap) =>
  next.timeStamp - first.timeStamp < REPEAT_MS &&
  Math.hypot(next.clientX - first.clientX, next.clientY - first.clientY) < REPEAT_DISTANCE_PX;

/** แตะซ้ำเร็ว ๆ บนปุ่มที่ปิดหรือเปิดหน้าต่าง ครั้งที่สองต้องไม่ไปกดสิ่งที่โผล่มาแทนที่ปุ่มนั้น */
export function ignoreRepeatTap(tap: Tap): void {
  const onClick = (event: MouseEvent) => {
    // กดด้วยแป้นพิมพ์ได้ detail เป็น 0 และไม่มีตำแหน่ง
    if (event.detail === 0 || !isRepeat(tap, event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('click', onClick, true);
  setTimeout(() => window.removeEventListener('click', onClick, true), LISTEN_MS);
}
