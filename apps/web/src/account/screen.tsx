import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Button, ignoreRepeatTap, Notice } from '../platform/index.ts';
import styles from './account.module.css';
import { messageOf } from './api.ts';

type ScreenProps = {
  title: string;
  lead?: ReactNode;
  /** ขั้นที่เท่าไรของการสมัคร */
  step?: number;
  onBack?: (() => void) | undefined;
  children?: ReactNode;
};

const SIGN_UP_STEPS = 4;

/** หน้าเดี่ยวก่อนเข้าแอป เต็มจอบนมือถือ และเป็นการ์ดกลางจอบนแท็บเล็ต */
export function Screen({ title, lead, step, onBack, children }: ScreenProps) {
  return (
    <main className={styles.screen}>
      <section className={styles.panel}>
        {step && (
          <div className={styles.steps}>
            <span>
              ขั้นที่ {step} จาก {SIGN_UP_STEPS}
            </span>
            <div className={styles.bars} aria-hidden="true">
              {Array.from({ length: SIGN_UP_STEPS }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: จำนวนขั้นคงที่
                <span key={index} data-done={index < step ? '' : undefined} />
              ))}
            </div>
          </div>
        )}
        <h1>{title}</h1>
        {lead && <p className={styles.lead}>{lead}</p>}
        {children}
        {onBack && (
          <Button variant="plain" onClick={onBack}>
            ย้อนกลับ
          </Button>
        )}
      </section>
    </main>
  );
}

/** ทำงานทีละอย่าง กดซ้ำระหว่างรอไม่มีผล และแสดงข้อผิดพลาดเป็นภาษาไทย */
export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };
  /** ใช้เมื่อเปิดหน้าต่างใหม่ ที่ยังไม่ได้ทำอะไรผิด */
  const clearError = () => setError(null);
  return { busy, error, run, clearError };
}

type FormProps = {
  submit: string;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  onSubmit: () => void;
  children?: ReactNode;
};

/** แบบกรอกที่มีปุ่มเหลืองปุ่มเดียว */
export function Form({
  submit,
  busy = false,
  disabled = false,
  error,
  onSubmit,
  children,
}: FormProps) {
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
      {error && <Notice tone="error">{error}</Notice>}
      <Button type="submit" variant="next" disabled={busy || disabled}>
        {busy ? 'กำลังทำ' : submit}
      </Button>
    </form>
  );
}

type FirstStepFormProps = {
  /** คืน true เมื่อหน้าสรุปจะขึ้นแทน */
  onNext: () => boolean;
  children: ReactNode;
};

/** แบบกรอกที่มีหน้าสรุปต่อ แตะ "ไปต่อ" ซ้ำเร็ว ๆ ต้องไม่ไปกดปุ่มบันทึกที่ขึ้นมาแทน */
export function FirstStepForm({ onNext, children }: FirstStepFormProps) {
  const lastTap = useRef<MouseEvent | null>(null);
  return (
    <div
      onClickCapture={({ nativeEvent }) => {
        lastTap.current = nativeEvent.detail > 0 ? nativeEvent : null;
      }}
    >
      <Form
        submit="ไปต่อ"
        onSubmit={() => {
          if (onNext() && lastTap.current) ignoreRepeatTap(lastTap.current);
        }}
      >
        {children}
      </Form>
    </div>
  );
}

type Checked = {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] } | undefined;
};

/** ข้อความผิดของแต่ละช่องจาก schema ใน core ช่องที่ซ้อนกันใช้ชื่อช่องในสุด */
export function fieldErrors(result: Checked): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const { path, message } of result.error?.issues ?? []) {
    errors[String(path.at(-1) ?? '')] ??= message;
  }
  return errors;
}

export const onlyDigits = (text: string, length: number) =>
  text.replace(/\D/g, '').slice(0, length);
