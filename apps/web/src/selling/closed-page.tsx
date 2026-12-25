import { Button, Card, formatBaht, ignoreRepeatTap } from '../platform/index.ts';
import type { ClosedBill } from '../sync/index.ts';
import styles from './payment.module.css';

const CHANNEL_NAMES = {
  counter: null,
  takeaway: 'กลับบ้าน',
  dine_in: 'กินที่ร้าน',
  delivery: 'ส่งถึงบ้าน',
};

/** แสดงหลังบันทึกบิลลงเครื่องสำเร็จแล้วเท่านั้น */
export function ClosedPage({ closed, onNext }: { closed: ClosedBill; onNext: () => void }) {
  const { documentNo, totalSatang, changeSatang, queueNo, channel } = closed;
  const channelName = CHANNEL_NAMES[channel];
  return (
    <section className={styles.closed} aria-label="ปิดบิลแล้ว">
      <Card>
        <div className={styles.closedBody}>
          <div role="status">
            <h1>ปิดบิลแล้ว</h1>
            <p>
              {documentNo} ยอด {formatBaht(totalSatang)}
            </p>
            <div className={styles.change}>
              <span>เงินทอน</span>
              <strong>{formatBaht(changeSatang)}</strong>
            </div>
            {queueNo && (
              <div className={styles.queue}>
                <span>คิว</span>
                <strong>{queueNo}</strong>
                {channelName && <span>{channelName}</span>}
              </div>
            )}
          </div>
          <Button
            variant="next"
            onClick={({ nativeEvent }) => {
              // หน้าขายมาแทนที่ปุ่มนี้ทันที การแตะซ้ำจึงอาจไปโดนสินค้า
              ignoreRepeatTap(nativeEvent);
              onNext();
            }}
          >
            ขายบิลต่อไป
          </Button>
        </div>
      </Card>
    </section>
  );
}
