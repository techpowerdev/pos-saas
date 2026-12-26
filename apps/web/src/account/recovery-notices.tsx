import type { RecoveryNotice, RecoveryStatus } from '@pos/core';
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, Notice } from '../platform/index.ts';
import styles from './account.module.css';
import { ApiError, api } from './api.ts';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { noticeText } from './recovery-text.ts';
import { useTask } from './screen.tsx';

const REFRESH_MS = 60_000;

/** คำขอกู้ร้านที่เครื่องนี้ควรรู้ ถามไม่ได้ก็ไม่ต้องบอก เพราะการขายไม่เกี่ยว */
export function useRecoveryStatus() {
  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  const load = useCallback(async () => {
    if (document.visibilityState !== 'visible') return;
    const latest = await api.recovery().catch(() => null);
    if (latest) setStatus(latest);
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener('online', load);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [load]);
  return { status, setStatus };
}

type RecoveryNoticesProps = {
  notices: RecoveryNotice[];
  onChange: (status: RecoveryStatus) => void;
  /** หน้าต่างคัดค้านเปิดหรือปิด หน้าล็อกใช้หยุดรับ PIN และจบสิทธิ์เจ้าของ */
  onOpenChange?: (isOpen: boolean) => void;
};

/** แถบแจ้งว่ามีคนขอย้ายร้านไปเบอร์ใหม่ อยู่จนกว่าคำขอจะจบ */
export function RecoveryNotices({ notices, onChange, onOpenChange }: RecoveryNoticesProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = notices.find(({ id }) => id === openId);
  return (
    <>
      {notices.map((notice) => (
        <section key={notice.id} className={styles.reminder} aria-label="คำขอเปลี่ยนเบอร์เจ้าของ">
          <Notice tone="error">
            <strong>มีคนขอย้ายร้านไปเบอร์ลงท้าย {notice.newPhoneEnd}</strong> {noticeText(notice)}
          </Notice>
          {notice.canObject && (
            <Button
              size="small"
              onClick={() => {
                setOpenId(notice.id);
                onOpenChange?.(true);
              }}
            >
              ฉันไม่ได้ขอ
            </Button>
          )}
        </section>
      ))}
      {open && (
        <ObjectDialog
          notice={open}
          onChange={onChange}
          onClose={() => {
            setOpenId(null);
            onOpenChange?.(false);
          }}
        />
      )}
    </>
  );
}

type ObjectDialogProps = {
  notice: RecoveryNotice;
  onChange: (status: RecoveryStatus) => void;
  onClose: () => void;
};

function ObjectDialog({ notice, onChange, onClose }: ObjectDialogProps) {
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const { busy, error, run } = useTask();
  const object = () =>
    run(async () => {
      try {
        onChange(await api.objectRecovery(notice.id));
        setNeedsSignIn(false);
      } catch (caught) {
        const code = caught instanceof ApiError ? caught.code : '';
        if (!['owner_required', 'otp_required'].includes(code)) throw caught;
        setNeedsSignIn(true);
      }
    });
  if (!notice.canObject) {
    return (
      <Dialog title="คัดค้านแล้ว" onClose={onClose}>
        <Notice icon="ok">ร้านไม่ย้ายจนกว่าทีมงานจะตัดสิน</Notice>
        <p>ทีมงานจะโทรหาเบอร์ปัจจุบันของร้านเพื่อวิดีโอคอลดูบัตรประชาชน ถ้าไม่มาตรวจภายใน 3 วัน คำขออาจเดินต่อได้</p>
        <Button variant="next" onClick={onClose}>
          เข้าใจแล้ว
        </Button>
      </Dialog>
    );
  }
  return (
    <Dialog title="มีคนขอเปลี่ยนเบอร์เจ้าของ" onClose={onClose}>
      <p>
        ร้านจะย้ายไปเบอร์ลงท้าย {notice.newPhoneEnd} {noticeText(notice)}
      </p>
      {needsSignIn ? (
        <>
          <p>ยืนยันด้วยรหัส SMS ที่เบอร์ปัจจุบันของร้านก่อนคัดค้าน</p>
          <PhoneSignIn onDone={object} />
          {error && <Notice tone="error">{error}</Notice>}
        </>
      ) : (
        <>
          <Notice>
            <strong>ถ้าคุณไม่ได้ขอ ให้คัดค้าน</strong> ทีมงานจะโทรหาเบอร์ปัจจุบันเพื่อตรวจบัตรของคุณ คัดค้านได้ครั้งเดียว
          </Notice>
          {error && <Notice tone="error">{error}</Notice>}
          <Button variant="next" disabled={busy} onClick={object}>
            {busy ? 'กำลังทำ' : 'ฉันยังเป็นเจ้าของ'}
          </Button>
        </>
      )}
    </Dialog>
  );
}
