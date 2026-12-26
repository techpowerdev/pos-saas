import { type TicketClaim, tableLabel } from '@pos/core';
import { type ReactNode, useEffect, useRef } from 'react';
import { Button, Card, Icon, ignoreRepeatTap, Notice } from '../platform/index.ts';
import { timeText } from '../sync/index.ts';
import { sittingText } from './table-text.ts';
import styles from './tables.module.css';

type StepProps = {
  tableName: string;
  /** ยอดของโต๊ะที่จัดรูปแบบแล้ว */
  total: string;
  isBusy: boolean;
  onBack: () => void;
};

type FrameProps = StepProps & {
  heading: string;
  detail: string;
  /** หน้านี้ขึ้นมาแทนรายการของโต๊ะ โปรแกรมอ่านจอจึงต้องย้ายมาที่หัวข้อ */
  isStep?: boolean;
  children: ReactNode;
  actions: ReactNode;
};

/** สิ่งที่ต้องรู้ก่อนคิดเงินโต๊ะนี้ ขึ้นแทนรายการของโต๊ะ */
function Frame(props: FrameProps) {
  const { tableName, heading, detail, isStep = false, isBusy, onBack, children, actions } = props;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (isStep) title.current?.focus();
  }, [isStep]);
  return (
    <section className={`${styles.detailPane} ${styles.step}`} aria-label={tableLabel(tableName)}>
      <div className={styles.phoneOnly}>
        <Button size="small" disabled={isBusy} onClick={onBack}>
          <Icon name="back" size={20} />
          ทุกโต๊ะ
        </Button>
      </div>
      <header>
        <h1 ref={title} tabIndex={-1}>
          {heading}
        </h1>
        <p className={styles.detail}>{detail}</p>
      </header>
      <div className={styles.stepBody}>{children}</div>
      <footer className={styles.detailFoot}>{actions}</footer>
    </section>
  );
}

type ClaimedTicketProps = StepProps & {
  claim: TicketClaim;
  now: number;
  /** `null` คือเครื่องนี้รับเงินไม่ได้ */
  onTakeOver: (() => void) | null;
};

/** เครื่องอื่นกำลังคิดเงินโต๊ะนี้ จึงสั่งเพิ่มหรือยกเลิกไม่ได้ */
export function ClaimedTicket({ claim, now, onTakeOver, ...step }: ClaimedTicketProps) {
  const { registerName, staffName, claimedAt } = claim;
  return (
    <Frame
      {...step}
      heading={tableLabel(step.tableName)}
      detail={`ยอด ${step.total}`}
      actions={
        <>
          {onTakeOver && (
            <Button
              disabled={step.isBusy}
              onClick={({ nativeEvent }) => {
                ignoreRepeatTap(nativeEvent);
                onTakeOver();
              }}
            >
              {step.isBusy ? 'กำลังเช็กกับเครื่องอื่น' : 'คิดเงินที่เครื่องนี้แทน'}
            </Button>
          )}
          <Button variant="next" disabled={step.isBusy} onClick={step.onBack}>
            กลับไปที่โต๊ะ
          </Button>
        </>
      }
    >
      <Card>
        <h2 className={styles.zone}>กำลังคิดเงินที่ {registerName}</h2>
        <dl className={styles.facts}>
          <div>
            <dt>คนคิดเงิน</dt>
            <dd>{staffName}</dd>
          </div>
          <div>
            <dt>เริ่มเมื่อ</dt>
            <dd>
              {timeText(claimedAt, new Date(now).toISOString())} ({sittingText(claimedAt, now)}ที่แล้ว)
            </dd>
          </div>
        </dl>
      </Card>
      <Notice>สั่งเพิ่มหรือยกเลิกได้หลัง {registerName} คิดเงินเสร็จ</Notice>
      {onTakeOver && (
        <Notice>คิดเงินแทนเฉพาะเมื่อเครื่องนั้นเสียหรือค้าง ถาม{staffName}ก่อนว่ารับเงินลูกค้าไปแล้วหรือยัง</Notice>
      )}
    </Frame>
  );
}

type UncheckedPaymentProps = StepProps & {
  /** `false` คือมีเน็ตแต่เซิร์ฟเวอร์ยังไม่ตอบ */
  isOffline: boolean;
  /** ครั้งล่าสุดที่ได้ข้อมูลจากเครื่องอื่น `null` คือยังไม่เคย */
  answeredAt: number | null;
  /** เครื่องอื่นที่กำลังคิดเงินตามที่รู้ล่าสุด */
  claim: TicketClaim | null;
  onConfirm: () => void;
};

/** คิดเงินโดยยังไม่รู้ว่าเครื่องอื่นทำอะไรกับโต๊ะนี้ ต้องถามคนก่อน */
export function UncheckedPayment(props: UncheckedPaymentProps) {
  const { isOffline, answeredAt, claim, onConfirm, ...step } = props;
  const label = tableLabel(step.tableName);
  const since =
    answeredAt === null
      ? ''
      : ` หลัง ${timeText(new Date(answeredAt).toISOString(), new Date().toISOString())}`;
  return (
    <Frame
      {...step}
      isStep
      heading={isOffline ? 'คิดเงินโดยไม่มีเน็ต' : 'ยังเช็กกับเครื่องอื่นไม่ได้'}
      detail={`${label} ยอด ${step.total}`}
      actions={
        <>
          <Button disabled={step.isBusy} onClick={step.onBack}>
            กลับไปที่โต๊ะ
          </Button>
          <Button
            variant="next"
            disabled={step.isBusy}
            onClick={({ nativeEvent }) => {
              // ปุ่มรับเงินขึ้นมาแทนที่ปุ่มนี้
              ignoreRepeatTap(nativeEvent);
              onConfirm();
            }}
          >
            ถามแล้ว คิดเงินต่อ
          </Button>
        </>
      }
    >
      <Card>
        <h2 className={styles.zone}>ถามเครื่องอื่นก่อนรับเงิน</h2>
        <ol className={styles.questions}>
          <li>มีใครเก็บเงิน{label} ไปแล้วหรือยัง</li>
          <li>
            มีใครสั่งเพิ่มให้{label}
            {since} ไหม
          </li>
        </ol>
      </Card>
      {claim && (
        <Notice tone="error">
          {claim.registerName} กำลังคิดเงินโต๊ะนี้อยู่ตามข้อมูลล่าสุด ถาม{claim.staffName}ก่อน
        </Notice>
      )}
      <Notice>ถ้าเก็บเงินซ้ำ บิลใบที่ส่งทีหลังจะไปรอให้เจ้าของตรวจ</Notice>
    </Frame>
  );
}
