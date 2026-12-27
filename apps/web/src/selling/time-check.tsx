import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Button, Dialog, Notice, TextField } from '../platform/index.ts';
import { confirmSaleTime, readTimeQuestion, syncNow, useSaleTimeUnsure } from '../sync/index.ts';
import styles from './sale.module.css';
import { fromTimeInputs, saleTimeText, toTimeInputs } from './time-text.ts';

/** นานกว่านี้ถือว่าไม่มีเน็ต ลูกค้ากำลังยืนรอ */
const WAIT_MS = 5000;

/** ถามวันและเวลาเมื่อนาฬิกาถูกเปลี่ยนและถามเซิร์ฟเวอร์ไม่ได้ หน้าข้างหลังยังอยู่ บิลที่ทำอยู่จึงไม่หาย */
export function TimeCheck() {
  return useSaleTimeUnsure() ? <TimeDialog /> : null;
}

type Step = 'asking' | 'confirm' | 'enter';

function TimeDialog() {
  const [step, setStep] = useState<Step>('asking');
  const [question, setQuestion] = useState<ReturnType<typeof readTimeQuestion>>(null);

  /** เซิร์ฟเวอร์ตอบแล้วหน้าต่างนี้หายเอง */
  const ask = useCallback(async (isCurrent: () => boolean = () => true) => {
    setStep('asking');
    await Promise.race([syncNow(), new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
    if (!isCurrent()) return;
    const latest = readTimeQuestion();
    setQuestion(latest);
    setStep(latest?.suggestedMs != null ? 'confirm' : 'enter');
  }, []);
  useEffect(() => {
    let isCurrent = true;
    void ask(() => isCurrent);
    return () => {
      isCurrent = false;
    };
  }, [ask]);

  if (step === 'asking' || !question) {
    return (
      <Dialog title="กำลังเช็กเวลา">
        <p role="status">นาฬิกาของเครื่องนี้อาจไม่ตรง กำลังถามเวลาจากระบบ</p>
      </Dialog>
    );
  }
  const retry = <Button onClick={() => void ask()}>ลองต่อเน็ตอีกครั้ง</Button>;
  const { suggestedMs } = question;
  if (step === 'confirm' && suggestedMs !== null) {
    return (
      <Dialog title="ตอนนี้วันและเวลานี้ใช่ไหม">
        <p className={styles.time}>{saleTimeText(suggestedMs)}</p>
        <Notice>
          ยังต่อเน็ตไม่ได้ และแอปไม่แน่ใจว่านาฬิกาของเครื่องนี้ตรง เวลานี้จะลงในใบเสร็จและยอดขาย บิลที่ทำอยู่ยังอยู่ครบ
        </Notice>
        <Button
          variant="next"
          onClick={() => {
            // เปิดหน้านี้ทิ้งไว้ได้ จึงใช้เวลาตอนกด
            const latest = readTimeQuestion()?.suggestedMs;
            if (latest == null || !confirmSaleTime(latest)) setStep('enter');
          }}
        >
          ใช่ เวลานี้ถูก
        </Button>
        <Button onClick={() => setStep('enter')}>ไม่ใช่ ใส่เวลาเอง</Button>
        {retry}
      </Dialog>
    );
  }
  return <EnterTime question={question}>{retry}</EnterTime>;
}

type EnterTimeProps = {
  question: NonNullable<ReturnType<typeof readTimeQuestion>>;
  children: React.ReactNode;
};

function EnterTime({ question: { minMs, maxMs }, children }: EnterTimeProps) {
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [error, setError] = useState<string>();
  const range = `ใส่ได้ตั้งแต่ ${saleTimeText(minMs)} ถึง ${saleTimeText(maxMs)} ถ้าเลยไปแล้วต้องต่อเน็ตก่อน`;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const entered = fromTimeInputs(date, time);
    if (entered === null) setError('ใส่วันที่และเวลาให้ครบ');
    else if (!confirmSaleTime(entered)) setError(range);
  };
  return (
    <Dialog title="ใส่วันและเวลาตอนนี้">
      <form className={styles.timeForm} onSubmit={submit} noValidate>
        <p>
          นาฬิกาของเครื่องนี้ถูกเปลี่ยน และยังต่อเน็ตไม่ได้ ดูเวลาจากโทรศัพท์หรือนาฬิกาอื่น เวลานี้จะลงในใบเสร็จและยอดขาย
        </p>
        <TextField
          label="วันที่"
          type="date"
          value={date}
          min={toTimeInputs(minMs).date}
          max={toTimeInputs(maxMs).date}
          onChange={(event) => setDate(event.target.value)}
        />
        <TextField
          label="เวลา"
          type="time"
          value={time}
          hint={error ? undefined : range}
          error={error}
          onChange={(event) => setTime(event.target.value)}
        />
        <Button variant="next" type="submit">
          ใช้เวลานี้
        </Button>
        {children}
      </form>
    </Dialog>
  );
}
