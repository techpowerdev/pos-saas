import { type Promptpay, promptpayPayload, promptpaySchema } from '@pos/core';
import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  Dialog,
  ignoreRepeatTap,
  Notice,
  QrCode,
  TextField,
} from '../platform/index.ts';
import { syncNow } from '../sync/index.ts';
import styles from './account.module.css';
import { api } from './api.ts';
import { useOwnerTask } from './owner-task.tsx';
import { Form, fieldErrors } from './screen.tsx';

const TEST_SATANG = 100;

const idFields = promptpaySchema.pick({ id: true });
const nameFields = promptpaySchema.pick({ accountName: true });

/** ตั้งพร้อมเพย์ของร้าน ต้องเห็นชื่อบัญชีจาก QR ทดสอบก่อนจึงเริ่มใช้ได้ */
export function PromptpayPage({ onEnded }: { onEnded: () => void }) {
  /** `undefined` คือยังโหลดไม่เสร็จ */
  const [saved, setSaved] = useState<Promptpay | null | undefined>();
  const [isEditing, setIsEditing] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const { busy, error, run, confirm } = useOwnerTask(onEnded);

  const load = () => run(async () => setSaved(await api.promptpay()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดครั้งเดียวเมื่อเปิดหน้า
  useEffect(() => {
    load();
  }, []);

  const save = (promptpay: Promptpay | null) =>
    run(async () => {
      setSaved(await api.updatePromptpay(promptpay));
      setIsEditing(false);
      setIsStopping(false);
      // เครื่องนี้ใช้เลขใหม่ทันที เครื่องอื่นได้ตอนรับข้อมูลร้านรอบถัดไป
      void syncNow();
    });

  /** เซิร์ฟเวอร์อาจบันทึกแล้วแต่คำตอบหาย จึงโหลดใหม่แทนการแสดงค่าที่จำไว้ */
  const cancel = () => {
    setIsEditing(false);
    setIsStopping(false);
    setSaved(undefined);
    load();
  };

  return (
    <>
      <h1>พร้อมเพย์ของร้าน</h1>
      {error && !isEditing && !isStopping && <Notice tone="error">{error}</Notice>}
      {saved === undefined && error && <Button onClick={load}>ลองใหม่</Button>}
      {saved && !isEditing && (
        <Card>
          <div className={styles.item}>
            <div>
              <h2>{saved.accountName}</h2>
              <p className={styles.detail}>พร้อมเพย์ {saved.id}</p>
            </div>
            <div className={styles.actions}>
              <Button disabled={busy} onClick={() => setIsEditing(true)}>
                เปลี่ยน
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={({ nativeEvent }) => {
                  // ปุ่มยืนยันในหน้าต่างอาจขึ้นมาทับปุ่มนี้พอดี
                  ignoreRepeatTap(nativeEvent);
                  setIsStopping(true);
                }}
              >
                เลิกใช้
              </Button>
            </div>
          </div>
        </Card>
      )}
      {saved !== undefined && (!saved || isEditing) && (
        <Card>
          <PromptpayForm isChange={saved !== null} busy={busy} error={error} onSubmit={save} />
        </Card>
      )}
      {isEditing && (
        <Button disabled={busy} onClick={cancel}>
          ไม่เปลี่ยน
        </Button>
      )}
      {isStopping && (
        <Dialog title="เลิกใช้พร้อมเพย์" onClose={cancel}>
          <p>หน้ารับเงินจะไม่มีปุ่มพร้อมเพย์ เครื่องที่ไม่มีเน็ตจะยังแสดง QR เดิมจนกว่าจะต่อเน็ต</p>
          {error && <Notice tone="error">{error}</Notice>}
          <Button variant="danger" disabled={busy} onClick={() => save(null)}>
            เลิกใช้
          </Button>
        </Dialog>
      )}
      {confirm}
    </>
  );
}

type PromptpayFormProps = {
  isChange: boolean;
  busy: boolean;
  error: string | null;
  onSubmit: (promptpay: Promptpay) => void;
};

function PromptpayForm({ isChange, busy, error, onSubmit }: PromptpayFormProps) {
  const [idText, setIdText] = useState('');
  const [accountName, setAccountName] = useState('');
  /** เลขที่แสดง QR ทดสอบอยู่ `null` คือยังใส่เลขไม่เสร็จ */
  const [testId, setTestId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (testId === null) {
    return (
      <Form
        submit="แสดง QR ทดสอบ 1 บาท"
        onSubmit={() => {
          const result = idFields.safeParse({ id: idText });
          setErrors(fieldErrors(result));
          if (result.success) setTestId(result.data.id);
        }}
      >
        <TextField
          label="เบอร์มือถือหรือเลข 13 หลักที่ผูกพร้อมเพย์"
          hint="แนะนำให้ใช้เบอร์มือถือ เพราะคนที่สแกน QR อ่านเลขนี้ได้"
          inputMode="tel"
          autoComplete="off"
          maxLength={20}
          value={idText}
          error={errors.id}
          onChange={(event) => setIdText(event.target.value)}
        />
        {isChange && (
          <Notice>เครื่องที่ไม่มีเน็ตจะใช้เลขเดิมจนกว่าจะต่อเน็ต อย่าเพิ่งปิดบัญชีเดิมจนทุกเครื่องต่อเน็ตแล้ว</Notice>
        )}
      </Form>
    );
  }
  return (
    <Form
      submit="ชื่อถูกต้อง เริ่มใช้"
      busy={busy}
      error={error}
      onSubmit={() => {
        const result = nameFields.safeParse({ accountName });
        setErrors(fieldErrors(result));
        if (result.success) onSubmit({ id: testId, ...result.data });
      }}
    >
      <div className={styles.testQr}>
        <QrCode
          text={promptpayPayload(testId, TEST_SATANG)}
          label={`QR ทดสอบ 1 บาท ของพร้อมเพย์ ${testId}`}
        />
        <strong>พร้อมเพย์ {testId}</strong>
      </div>
      <Notice>
        สแกนด้วยแอปธนาคารแล้วดูว่าขึ้นชื่อบัญชีของร้านและยอด 1.00 บาท ไม่ต้องกดโอน ถ้าเลขผิด เงินจะเข้าบัญชีคนอื่น
      </Notice>
      {/* ไทยพาณิชย์ขึ้น "บัญชีรับเงินไม่ถูกต้อง" เมื่อบัญชีต้นทางคือบัญชีที่ผูกพร้อมเพย์นี้ */}
      <p className={styles.detail}>ถ้าแอปไม่รับบัญชีนี้ อาจเพราะเป็นการโอนเข้าบัญชีตัวเอง ให้สแกนโดยใช้บัญชีอื่น</p>
      <TextField
        label="ชื่อบัญชีที่ขึ้นในแอปธนาคาร"
        hint="ชื่อนี้แสดงใต้ QR ให้ลูกค้าเทียบก่อนโอน"
        autoComplete="off"
        maxLength={120}
        value={accountName}
        error={errors.accountName}
        onChange={(event) => setAccountName(event.target.value)}
      />
      <Button
        disabled={busy}
        onClick={() => {
          setTestId(null);
          // ชื่อที่เห็นเป็นของเลขเดิม เลขใหม่ต้องสแกนดูใหม่
          setAccountName('');
        }}
      >
        แก้เลขพร้อมเพย์
      </Button>
    </Form>
  );
}
