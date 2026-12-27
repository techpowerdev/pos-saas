import type { DeviceProfile } from '@pos/core';
import { useEffect, useRef, useState } from 'react';
import { Dialog, formatBaht, Notice } from '../platform/index.ts';
import { saleTimeIso } from '../sync/index.ts';
import styles from './account.module.css';
import { messageOf } from './api.ts';
import { deviceStore } from './device-store.ts';
import { PinEntry, usePinEntry } from './pin-entry.tsx';
import { WRONG_PIN_TEXT } from './texts.ts';
import { checkOwnerPin } from './unlock.ts';

type Owner = DeviceProfile['staff'][number];

const REVOKED_TEXT = 'เครื่องนี้ถูกถอดออกจากร้านแล้ว อนุมัติไม่ได้';

export type ApprovalRequest = {
  /** สิ่งที่กำลังจะอนุมัติ เช่น "ลดทั้งบิล 15%" */
  title: string;
  /** ไม่ใส่เมื่อเรื่องนั้นไม่เกี่ยวกับเงิน */
  amountSatang?: number;
  /** ไม่รับ PIN จากแป้นพิมพ์ ใช้ในหน้าที่มีเครื่องสแกน เพราะเครื่องสแกนพิมพ์เลขบาร์โค้ดเป็น PIN ได้ */
  touchOnly?: boolean;
  /** ยกเลิกแล้วหน้าต่างปิดและถือว่าไม่อนุมัติ */
  signal?: AbortSignal;
};
export type Approval = { approvedBy: string; approvedAt: string };

type Pending = { id: number; request: ApprovalRequest; finish: (result: Approval | null) => void };

/**
 * ขอให้เจ้าของใส่ PIN ใช้ได้ตอนไม่มีเน็ต และไม่เปิดสิทธิ์เจ้าของบนเซิร์ฟเวอร์
 *
 * `askOwner` คืน null เมื่อปิดหน้าต่าง ผลที่ได้ใช้ได้กับเรื่องที่ขอเรื่องเดียว
 * ต้องบันทึกลงในเอกสารนั้นทันที และขอใหม่เมื่อยอดหรือรายการเปลี่ยน
 * ให้วาง `approvalDialog` ไว้ในหน้าที่เรียก
 */
export function useOwnerApproval() {
  const [pending, setPending] = useState<Pending | null>(null);
  const latest = useRef<Pending | null>(null);
  const count = useRef(0);

  const askOwner = (request: ApprovalRequest) =>
    new Promise<Approval | null>((resolve) => {
      latest.current?.finish(null);
      const id = ++count.current;
      const finish = (result: Approval | null) => {
        resolve(result);
        if (latest.current?.id !== id) return;
        latest.current = null;
        setPending(null);
      };
      latest.current = { id, request, finish };
      setPending(latest.current);
      request.signal?.addEventListener('abort', () => finish(null));
    });
  // ออกจากหน้าที่ขอแล้วถือว่าไม่อนุมัติ
  useEffect(() => () => latest.current?.finish(null), []);

  const approvalDialog = pending && (
    <ApprovalDialog key={pending.id} request={pending.request} onFinish={pending.finish} />
  );
  return { askOwner, approvalDialog };
}

type ApprovalDialogProps = {
  request: ApprovalRequest;
  /** เรียกซ้ำได้ มีผลเฉพาะครั้งแรก */
  onFinish: (result: Approval | null) => void;
};

function ApprovalDialog({ request, onFinish }: ApprovalDialogProps) {
  const [owner, setOwner] = useState<Owner>();
  const [problem, setProblem] = useState<string | null>(null);
  const subject = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // เบราว์เซอร์โฟกัสปุ่มปิดให้ ถ้าไม่ย้าย การกด Enter หลังพิมพ์ PIN จะปิดหน้าต่าง
    subject.current?.focus();
    // อ่านใหม่ทุกครั้ง PIN ที่เพิ่งเปลี่ยนจึงใช้ได้ทันที
    deviceStore.access().then(
      ({ profile, revoked }) => {
        const found = profile?.staff.find((person) => person.role === 'owner');
        if (found && !revoked) setOwner(found);
        else setProblem('เครื่องนี้ไม่มีข้อมูลของเจ้าของ กรุณาต่อเน็ตแล้วเปิดแอปใหม่');
      },
      (error) => setProblem(messageOf(error)),
    );
  }, []);

  const entry = usePinEntry({
    person: owner,
    keyboard: !request.touchOnly,
    onPin: async (pin) => {
      if (!owner) return null;
      const result = await checkOwnerPin(owner, pin);
      if (result === 'correct') {
        // เครื่องอาจเพิ่งรู้ว่าถูกถอดระหว่างที่หน้านี้เปิดอยู่
        if ((await deviceStore.access()).revoked) return REVOKED_TEXT;
        onFinish({ approvedBy: owner.id, approvedAt: saleTimeIso() });
      }
      return result === 'wrong' ? WRONG_PIN_TEXT : null;
    },
  });

  return (
    <Dialog title="ให้เจ้าของใส่ PIN" guardBehind onClose={() => onFinish(null)}>
      <p ref={subject} tabIndex={-1} className={styles.approval}>
        <span>{request.title}</span>
        {request.amountSatang !== undefined && (
          <strong>{formatBaht(request.amountSatang)} บาท</strong>
        )}
      </p>
      {problem && <Notice tone="error">{problem}</Notice>}
      {owner && (
        <>
          <p className={styles.detail}>{owner.name} อนุมัติเรื่องนี้เรื่องเดียว และจะบันทึกไว้ในประวัติ</p>
          <PinEntry {...entry.view} />
        </>
      )}
    </Dialog>
  );
}
