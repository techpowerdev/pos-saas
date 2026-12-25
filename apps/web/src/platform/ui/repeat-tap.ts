type Tap = Pick<MouseEvent, 'clientX' | 'clientY' | 'timeStamp'>;

const REPEAT_MS = 500;
const REPEAT_DISTANCE_PX = 48;
/** เครื่องที่ช้าอาจส่งการแตะมาหลังเวลาจริง จึงดักไว้นานกว่าแล้วตัดสินจากเวลาที่แตะ */
const LISTEN_MS = 2000;

/** การแตะครั้งที่สองของนิ้วเดิม แตะที่อื่นหรือช้ากว่านี้คือตั้งใจกดปุ่มใหม่ */
const isRepeat = (first: Tap, next: Tap) =>
  next.timeStamp - first.timeStamp < REPEAT_MS &&
  Math.hypot(next.clientX - first.clientX, next.clientY - first.clientY) < REPEAT_DISTANCE_PX;

/**
 * แตะซ้ำเร็ว ๆ บนปุ่มที่เปลี่ยนจอ หรือเปิดปิดหน้าต่าง ต้องไม่ไปกดสิ่งที่ขึ้นมาแทน
 * นับใหม่ทุกครั้งที่แตะซ้ำ ที่เดิมจึงรับการแตะเมื่อหยุดแตะครบเวลาแล้ว
 */
export function ignoreRepeatTap(tap: Tap): void {
  let last = tap;
  const onClick = (event: MouseEvent) => {
    // กดด้วยแป้นพิมพ์ได้ detail เป็น 0 และไม่มีตำแหน่ง
    if (event.detail === 0) return;
    // แตะที่อื่นหรือหยุดแล้วแตะใหม่คือตั้งใจ กลับมาแตะที่เดิมต่อได้ทันที
    if (!isRepeat(last, event)) {
      clearTimeout(timer);
      stop();
      return;
    }
    last = event;
    clearTimeout(timer);
    timer = setTimeout(stop, LISTEN_MS);
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('click', onClick, true);
  const stop = () => window.removeEventListener('click', onClick, true);
  let timer = setTimeout(stop, LISTEN_MS);
}
