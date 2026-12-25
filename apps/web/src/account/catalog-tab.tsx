import type { DeviceProfile } from '@pos/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CatalogPage,
  type CatalogStart,
  type Connection,
  StockPage,
  type StockWorker,
} from '../catalog/index.ts';
import { Dialog, type LeaveState, TextField } from '../platform/index.ts';
import { ApiError, api, messageOf } from './api.ts';
import { DatabaseOpening } from './database-opening.tsx';
import { deviceStore } from './device-store.ts';
import { useOwnerApproval } from './owner-approval.tsx';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { Form, onlyDigits, useTask } from './screen.tsx';
import { unlock } from './unlock.ts';
import { useDeviceDatabase } from './use-device-database.ts';

/** วิธียืนยันตัวใหม่เมื่อสิทธิ์เจ้าของหมดอายุ */
export type OwnerSignIn =
  | { method: 'pin'; person: DeviceProfile['staff'][number]; onSignedIn: () => void }
  | { method: 'otp'; shopId: string };

type CatalogTabProps = {
  signIn: OwnerSignIn;
  onEnded: () => void;
  onLeaveStateChange: (state: LeaveState) => void;
  leave: (action: () => void) => void;
  /** เปิดมาจากหน้าเริ่มต้น */
  start?: CatalogStart | undefined;
  onStartClosed: () => void;
};

/** หน้าสินค้า พร้อมขอ PIN หรือ SMS ใหม่ในหน้าเดิมเมื่อสิทธิ์หมดอายุ ค่าที่กรอกไว้จึงไม่หาย */
export function CatalogTab(props: CatalogTabProps) {
  const { signIn, onEnded, onLeaveStateChange, leave } = props;
  const [asking, setAsking] = useState(false);
  /** คำขอที่รอการยืนยันอยู่ ยืนยันครั้งเดียวทำต่อได้ทุกคำขอ */
  const waiting = useRef<((ok: boolean) => void)[]>([]);
  const latest = useRef(onEnded);
  useEffect(() => {
    latest.current = onEnded;
  });

  // เครื่องขายผูกกับร้านอยู่แล้ว ส่วนมือถืออาจยืนยันด้วยเบอร์ของอีกร้าน
  const shopId = signIn.method === 'otp' ? signIn.shopId : null;
  /** มีการยืนยันตัวใหม่ และยังไม่รู้ว่าเป็นร้านเดิม */
  const shopUnknown = useRef(false);

  const connection = useMemo<Connection>(() => {
    const ask = () =>
      new Promise<boolean>((resolve) => {
        waiting.current.push(resolve);
        setAsking(true);
      });
    /** ตรวจก่อนส่งทุกคำขอจนกว่าจะรู้ผล ค่าที่กรอกค้างไว้จึงไม่ลงร้านอื่นแม้เน็ตสะดุดกลางทาง */
    const requireSameShop = async () => {
      if (!shopUnknown.current || shopId === null) return;
      const { owner } = await api.me();
      if (owner && owner.shop?.id !== shopId) {
        latest.current();
        throw new ApiError('other_shop', 'เบอร์นี้เป็นของอีกร้าน ค่าที่กรอกไว้ไม่ถูกบันทึก');
      }
      if (owner) shopUnknown.current = false;
    };
    const send: Connection['request'] = async (...args) => {
      await requireSameShop();
      try {
        return await api.request(...args);
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'owner_required')) throw error;
        // สิทธิ์เจ้าของหมดเพราะเครื่องถูกถอด การใส่ PIN ใหม่ไม่ช่วย
        if (shopId === null) await api.device();
        shopUnknown.current = true;
        if (!(await ask())) throw error;
        await requireSameShop();
        return api.request(...args);
      }
    };
    return {
      messageOf,
      request: async (...args) => {
        try {
          return await send(...args);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'device_revoked') latest.current();
          throw error;
        }
      },
    };
  }, [shopId]);

  const ownerId = signIn.method === 'pin' ? signIn.person.id : null;
  const worker = useMemo<StockWorker | null>(
    // เจ้าของที่ใช้เครื่องอยู่ใส่ PIN ตอนเข้าแล้ว จึงไม่ถามซ้ำ
    () => (ownerId === null ? null : { id: ownerId, role: 'owner', askOwner: async () => ownerId }),
    [ownerId],
  );

  const finish = (ok: boolean) => {
    for (const resolve of waiting.current.splice(0)) resolve(ok);
    setAsking(false);
  };

  return (
    <>
      <CatalogPage
        connection={connection}
        openDatabase={deviceStore.database}
        worker={worker}
        onLeaveStateChange={onLeaveStateChange}
        leave={leave}
        start={props.start}
        onStartClosed={props.onStartClosed}
      />
      {asking && (
        <Dialog title="ยืนยันว่าเป็นเจ้าของ" onClose={() => finish(false)}>
          <p>ไม่ได้ใช้งานนานหรือเพิ่งต่อเน็ต ยืนยันแล้วทำต่อจากเดิมได้เลย</p>
          {signIn.method === 'pin' ? (
            <OwnerPin
              person={signIn.person}
              onDone={() => {
                signIn.onSignedIn();
                finish(true);
              }}
            />
          ) : (
            <PhoneSignIn onDone={() => finish(true)} />
          )}
        </Dialog>
      )}
    </>
  );
}

type StockTabProps = { sellerId: string; onRevoked: () => void };

/** หน้าสินค้าของคนขาย "นับใหม่" ขอ PIN เจ้าของในหน้านี้ */
export function StockTab({ sellerId, onRevoked }: StockTabProps) {
  const { database, failed, retry } = useDeviceDatabase();
  const { askOwner, approvalDialog } = useOwnerApproval();
  const latest = useRef({ askOwner, onRevoked });
  useEffect(() => {
    latest.current = { askOwner, onRevoked };
  });
  const connection = useMemo<Connection>(
    () => ({
      messageOf,
      request: async (...args) => {
        try {
          return await api.request(...args);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'device_revoked') {
            latest.current.onRevoked();
          }
          throw error;
        }
      },
    }),
    [],
  );
  const worker = useMemo<StockWorker>(
    () => ({
      id: sellerId,
      role: 'cashier',
      askOwner: async (title) => (await latest.current.askOwner({ title }))?.approvedBy ?? null,
    }),
    [sellerId],
  );
  if (!database) return <DatabaseOpening failed={failed} onRetry={retry} what="รายการสินค้า" />;
  return (
    <>
      <StockPage connection={connection} database={database} worker={worker} />
      {approvalDialog}
    </>
  );
}

type OwnerPinProps = { person: DeviceProfile['staff'][number]; onDone: () => void };

function OwnerPin({ person, onDone }: OwnerPinProps) {
  const [pin, setPin] = useState('');
  const { busy, error, run } = useTask();
  const submit = () =>
    run(async () => {
      const result = await unlock(person, pin);
      setPin('');
      if (result.status === 'open' && result.ownerOnline) return onDone();
      throw new ApiError(
        result.status,
        {
          open: 'ต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองใหม่',
          wrong: 'PIN ไม่ถูกต้อง ลองใหม่อีกครั้ง',
          paused: 'ใส่ PIN ผิดหลายครั้ง รอสักครู่แล้วลองใหม่',
          refused: result.status === 'refused' ? result.message : '',
        }[result.status],
      );
    });
  return (
    <Form submit="ยืนยัน" busy={busy} disabled={pin.length < 6} error={error} onSubmit={submit}>
      <TextField
        label={`PIN 6 หลักของ ${person.name}`}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoFocus
        value={pin}
        onChange={(event) => setPin(onlyDigits(event.target.value, 6))}
      />
    </Form>
  );
}
