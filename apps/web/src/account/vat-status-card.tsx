import { type Register, type ShopTaxProfile, type VatChange, vatChangeSchema } from '@pos/core';
import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  Dialog,
  dateText,
  ignoreRepeatTap,
  Notice,
  TextField,
} from '../platform/index.ts';
import styles from './account.module.css';
import { ApiError, api } from './api.ts';
import { useOwnerTask } from './owner-task.tsx';
import { FirstStepForm, Form, fieldErrors } from './screen.tsx';
import { TaxIdField } from './tax-id-field.tsx';
import { VatDetailsDialog } from './vat-details-dialog.tsx';

type VatStatusCardProps = {
  profile: ShopTaxProfile;
  /** ค่าล่าสุดจากเซิร์ฟเวอร์ */
  onProfile: (profile: ShopTaxProfile) => void;
  onEnded: () => void;
};

/** `start` และ `stop` จำไว้ตอนเปิด สถานะอาจเปลี่ยนระหว่างที่กรอกอยู่ */
type Open = 'start' | 'stop' | 'cancel' | 'details';

const changeName = (vatRegistered: boolean) => (vatRegistered ? 'เริ่มจด VAT' : 'เลิกจด VAT');
/** ข้อมูลบนจอเก่าแล้ว ต้องโหลดใหม่ก่อนลองอีกครั้ง */
const STALE_CODES = ['vat_change_started', 'vat_date_out_of_range', 'vat_not_registered'];

/** สถานะ VAT ของร้าน และการเปลี่ยนที่ตั้งวันไว้ล่วงหน้า (ADR C8-01) */
export function VatStatusCard({ profile, onProfile, onEnded }: VatStatusCardProps) {
  const [open, setOpen] = useState<Open | null>(null);
  const { busy, error, run, clearError, confirm } = useOwnerTask(onEnded);
  const { vatRegistered, scheduled } = profile;

  const reload = async () => onProfile(await api.taxProfile());
  const change = (send: () => Promise<ShopTaxProfile>) =>
    run(async () => {
      try {
        onProfile(await send());
        setOpen(null);
      } catch (caught) {
        if (caught instanceof ApiError && STALE_CODES.includes(caught.code)) {
          await reload().catch(() => {});
        }
        throw caught;
      }
    });
  const show = (next: Open) => {
    clearError();
    setOpen(next);
  };
  const close = () => {
    setOpen(null);
    // คำขอที่ส่งไปแล้วยังไม่จบ ผลหรือข้อผิดพลาดของมันจะขึ้นบนการ์ดเอง
    if (busy) return;
    // เซิร์ฟเวอร์อาจบันทึกแล้วแต่คำตอบหาย
    if (error) run(reload);
  };

  return (
    <>
      <Card>
        <div className={styles.form}>
          <h2>สถานะ VAT</h2>
          <strong>{vatRegistered ? 'จด VAT แล้ว' : 'ยังไม่จด VAT'}</strong>
          {vatRegistered && (
            <>
              <SellerDetails details={profile} />
              <Button disabled={busy} onClick={() => show('details')}>
                แก้ชื่อ เลข หรือที่อยู่
              </Button>
            </>
          )}
          {scheduled && (
            <>
              <p className={styles.detail}>ตั้งไว้แล้ว</p>
              <strong>
                {changeName(scheduled.vatRegistered)} วันที่ {dateText(scheduled.effectiveFrom)}
              </strong>
              {scheduled.vatRegistered && <SellerDetails details={scheduled} />}
              <DevicesToConnect savedAt={scheduled.savedAt} />
            </>
          )}
          {error && !open && (
            <>
              <Notice tone="error">{error}</Notice>
              <Button onClick={() => run(reload)}>ลองใหม่</Button>
            </>
          )}
          <div className={styles.actions}>
            <Button disabled={busy} onClick={() => show(vatRegistered ? 'stop' : 'start')}>
              {scheduled ? 'แก้วันหรือข้อมูล VAT' : `ตั้งวัน${changeName(!vatRegistered)}`}
            </Button>
            {scheduled && (
              <Button
                variant="danger"
                disabled={busy}
                onClick={({ nativeEvent }) => {
                  // ปุ่มยืนยันในหน้าต่างอาจขึ้นมาทับปุ่มนี้พอดี
                  ignoreRepeatTap(nativeEvent);
                  show('cancel');
                }}
              >
                ยกเลิกที่ตั้งไว้
              </Button>
            )}
          </div>
        </div>
      </Card>
      {(open === 'start' || open === 'stop') && (
        <VatChangeDialog
          isStart={open === 'start'}
          profile={profile}
          busy={busy}
          error={error}
          onSubmit={(values) => change(() => api.scheduleVat(values))}
          onClose={close}
        />
      )}
      {open === 'details' && (
        <VatDetailsDialog
          profile={profile}
          busy={busy}
          error={error}
          onSubmit={(details) => change(() => api.updateVatDetails(details))}
          onClose={close}
        />
      )}
      {open === 'cancel' && (
        <Dialog title="ยกเลิกที่ตั้งไว้" onClose={close}>
          <p>ร้านจะ{vatRegistered ? 'จด VAT ต่อไป' : 'ยังไม่จด VAT เหมือนเดิม'}</p>
          {error && <Notice tone="error">{error}</Notice>}
          <Button
            variant="danger"
            disabled={busy || !scheduled}
            onClick={() => {
              if (scheduled) change(() => api.cancelVatChange(scheduled.effectiveFrom));
            }}
          >
            ยกเลิกที่ตั้งไว้
          </Button>
        </Dialog>
      )}
      {confirm}
    </>
  );
}

type Details = Pick<ShopTaxProfile, 'legalName' | 'taxId' | 'address'>;

const SellerDetails = ({ details }: { details: Details }) => (
  <div className={styles.longText}>
    <p>{details.legalName}</p>
    <p>เลขผู้เสียภาษี {details.taxId}</p>
    <p>{details.address}</p>
  </div>
);

/** เครื่องที่ไม่ได้รับวันใหม่จะขายด้วยสถานะเดิม และบิลหลังวันเริ่มถูกกัก */
function DevicesToConnect({ savedAt }: { savedAt: string }) {
  const [registers, setRegisters] = useState<Register[] | 'failed'>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: โหลดใหม่เมื่อตั้งวันใหม่
  useEffect(() => {
    let isCurrent = true;
    api
      .registers()
      .catch(() => 'failed' as const)
      .then((result) => {
        if (isCurrent) setRegisters(result);
      });
    return () => {
      isCurrent = false;
    };
  }, [savedAt]);

  if (registers === 'failed') {
    return <Notice>ตรวจไม่ได้ว่าเครื่องไหนยังไม่ได้ต่อเน็ต ก่อนวันเริ่มให้เปิดแอปทุกเครื่องตอนมีเน็ต</Notice>;
  }
  const waiting = registers.flatMap(({ name, device }) => {
    const seenMs = Date.parse(device?.lastSeenAt ?? '') || 0;
    return device && seenMs < Date.parse(savedAt) ? [`${name} (${device.label})`] : [];
  });
  if (waiting.length === 0) return null;
  return (
    <Notice>
      <strong>เปิดแอปในเครื่องเหล่านี้ตอนมีเน็ตก่อนวันเริ่ม</strong> {waiting.join(', ')}
      <br />
      ถ้าไม่ได้ต่อเน็ต บิลของเครื่องนั้นจะรอให้เจ้าของตรวจ รายชื่อนี้อาจช้า 5 นาที
    </Notice>
  );
}

type VatChangeDialogProps = {
  isStart: boolean;
  profile: ShopTaxProfile;
  busy: boolean;
  error: string | null;
  onSubmit: (change: VatChange) => void;
  onClose: () => void;
};

function VatChangeDialog({
  isStart,
  profile,
  busy,
  error,
  onSubmit,
  onClose,
}: VatChangeDialogProps) {
  const { scheduled, firstDate, lastDate } = profile;
  const [values, setValues] = useState({
    effectiveFrom: scheduled?.effectiveFrom ?? firstDate,
    legalName: scheduled?.legalName ?? '',
    taxId: scheduled?.taxId ?? profile.taxId ?? '',
    address: scheduled?.address ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** ผ่านการตรวจแล้ว รอเจ้าของอ่านผลที่ตามมา */
  const [checked, setChecked] = useState<VatChange | null>(null);

  const text = (name: keyof typeof values) => ({
    value: values[name],
    error: errors[name],
    onChange: ({ target }: { target: { value: string } }) =>
      setValues((now) => ({ ...now, [name]: target.value })),
  });
  const check = (): boolean => {
    const { effectiveFrom, ...seller } = values;
    const vat = isStart ? { registered: true, ...seller } : { registered: false };
    const result = vatChangeSchema.safeParse({ effectiveFrom, vat });
    const found = fieldErrors(result);
    if (!found.effectiveFrom && (effectiveFrom < firstDate || effectiveFrom > lastDate)) {
      found.effectiveFrom = `เลือกวันที่ ${dateText(firstDate)} ถึง ${dateText(lastDate)}`;
    }
    setErrors(found);
    if (!result.data || found.effectiveFrom) return false;
    setChecked(result.data);
    return true;
  };

  const title = changeName(isStart);
  if (checked) {
    return (
      <Dialog title={`${title} วันที่ ${dateText(checked.effectiveFrom)}`} onClose={onClose}>
        <Form submit="บันทึก" busy={busy} error={error} onSubmit={() => onSubmit(checked)}>
          {checked.vat.registered ? (
            <>
              <SellerDetails details={checked.vat} />
              <p>ราคาขายไม่เปลี่ยน และถือว่ารวม VAT แล้ว</p>
              <p>สินค้าที่ยกเว้น VAT ต้องเลือกเองในหน้าสินค้าก่อนวันเริ่ม</p>
              <Notice>
                <strong>แอปยังออกใบกำกับภาษีไม่ได้</strong> ร้านต้องออกใบกำกับภาษีด้วยวิธีอื่น
              </Notice>
            </>
          ) : (
            <p>บิลตั้งแต่วันนั้นไม่มี VAT ราคาขายไม่เปลี่ยน เลขผู้เสียภาษียังอยู่บนใบเสร็จ</p>
          )}
          <p>บิลก่อนวันนั้นไม่เปลี่ยน</p>
        </Form>
        <Button disabled={busy} onClick={() => setChecked(null)}>
          กลับไปแก้
        </Button>
      </Dialog>
    );
  }
  return (
    <Dialog title={title} onClose={onClose}>
      <FirstStepForm onNext={check}>
        <TextField
          type="date"
          label={isStart ? 'วันเริ่มจด VAT' : 'วันเลิกจด VAT'}
          hint={
            isStart
              ? 'ดูจากใบทะเบียน ภ.พ.20 เลือกได้ตั้งแต่พรุ่งนี้'
              : 'ใช้วันที่สรรพากรสั่งขีดชื่อออกจากทะเบียน ไม่ใช่วันที่ยื่นขอ เลือกได้ตั้งแต่พรุ่งนี้'
          }
          min={firstDate}
          max={lastDate}
          {...text('effectiveFrom')}
        />
        {isStart && (
          <>
            <TextField label="ชื่อผู้เสียภาษี" {...text('legalName')} />
            <TaxIdField {...text('taxId')} />
            <TextField label="ที่อยู่ตามใบทะเบียน" {...text('address')} />
          </>
        )}
        <p className={styles.detail}>
          {isStart
            ? 'ถ้าวันบนใบทะเบียนผ่านมาแล้ว ให้เลือกพรุ่งนี้ บิลก่อนหน้านั้นไม่มี VAT ในแอป ให้ใช้รายงานยอดขายช่วงนั้นคุยกับสำนักงานบัญชี'
            : 'ถ้าวันนั้นผ่านมาแล้ว ให้เลือกพรุ่งนี้ บิลก่อนหน้านั้นยังมี VAT ในแอป ให้ใช้รายงานยอดขายช่วงนั้นคุยกับสำนักงานบัญชี'}
        </p>
      </FirstStepForm>
    </Dialog>
  );
}
