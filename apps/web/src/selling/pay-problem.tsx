import { tableLabel } from '@pos/core';
import { Button, Dialog, Notice } from '../platform/index.ts';
import { type PayProblem, saleTimeIso, timeText } from '../sync/index.ts';

type PayProblemDialogProps = {
  problem: PayProblem;
  tableName: string;
  isBusy: boolean;
  onLeave: () => void;
};

function describe(problem: PayProblem, tableName: string): { title: string; text: string } {
  const label = tableLabel(tableName);
  switch (problem.name) {
    case 'taken': {
      const { registerName, staffName, claimedAt } = problem.claim;
      return {
        title: `${registerName} คิดเงินแทนแล้ว`,
        text: `${staffName}เริ่มคิดเงิน${label} เมื่อ ${timeText(claimedAt, saleTimeIso())} อย่ารับเงินที่เครื่องนี้`,
      };
    }
    case 'gone':
      return {
        title: `${label} คิดเงินไปแล้ว`,
        text: 'เครื่องอื่นคิดเงินหรือยกเลิกรายการหมดแล้ว อย่ารับเงินซ้ำ',
      };
    case 'changed':
      return {
        title: `รายการของ${label} เปลี่ยน`,
        text: 'เครื่องอื่นสั่งเพิ่มหรือยกเลิกรายการ ดูรายการล่าสุดแล้วกดคิดเงินใหม่ก่อนรับเงิน',
      };
  }
}

/** ยังไม่ได้รับเงิน ต้องหยุดก่อนเก็บผิดยอดหรือเก็บซ้ำ */
export function PayProblemDialog(props: PayProblemDialogProps) {
  const { problem, tableName, isBusy, onLeave } = props;
  const { title, text } = describe(problem, tableName);
  return (
    <Dialog title={title} guardBehind onClose={onLeave}>
      <Notice tone="error">{text}</Notice>
      <Button variant="next" disabled={isBusy} onClick={onLeave}>
        กลับไปที่โต๊ะ
      </Button>
    </Dialog>
  );
}

const PARTLY_PAID = 'รับเงินบางส่วนแล้ว ปิดบิลนี้ให้จบ';

/** รับเงินบางส่วนแล้ว ต้องปิดบิลเดิมจนจบ */
export function PayProblemNotice({ problem }: { problem: PayProblem }) {
  return (
    <Notice tone="error">
      {problem.name === 'changed'
        ? `รายการของโต๊ะเปลี่ยน ${PARTLY_PAID} รายการที่เพิ่มยังค้างอยู่ที่โต๊ะ`
        : `${problem.name === 'taken' ? `${problem.claim.registerName} คิดเงินแทนแล้ว` : 'เครื่องอื่นคิดเงินโต๊ะนี้ไปแล้ว'} บอกเครื่องนั้นอย่าเก็บเงินซ้ำ ${PARTLY_PAID}`}
    </Notice>
  );
}
