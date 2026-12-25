import { BUSINESS_TYPES, type CreateShop, createShopSchema } from '@pos/core';
import { useRef, useState } from 'react';
import { ChoiceButton, Notice, TextField } from '../platform/index.ts';
import styles from './account.module.css';
import { ApiError, api } from './api.ts';
import { useNewPin } from './new-pin.tsx';
import { Form, fieldErrors, Screen, useTask } from './screen.tsx';
import { TaxIdField, TaxIdNotice } from './tax-id-field.tsx';

const TYPE_TEXTS: Record<(typeof BUSINESS_TYPES)[number], [title: string, detail: string]> = {
  cafe: ['กาแฟ / สั่งหน้าเคาน์เตอร์', 'ตัวเลือกเมนู เลขคิว'],
  retail: ['ค้าปลีก', 'บาร์โค้ด สต๊อก ขายตามน้ำหนัก'],
  service: ['บริการ', 'รายการที่ไม่ตัดสต๊อก'],
  other: ['ร้านแบบอื่น', 'ขายเป็นชิ้น ตามน้ำหนัก หรือเป็นครั้ง'],
};

type ChoiceProps = {
  title: string;
  detail: string;
  selected: boolean;
  onClick: () => void;
};
const Choice = ({ title, detail, selected, onClick }: ChoiceProps) => (
  <ChoiceButton selected={selected} onClick={onClick}>
    <span className={styles.choice}>
      <span>{title}</span>
      <span>{detail}</span>
    </span>
  </ChoiceButton>
);

type Draft = Pick<CreateShop, 'name' | 'businessType' | 'ownerName'> & {
  vat: boolean;
  legalName: string;
  taxId: string;
  address: string;
};
const EMPTY_DRAFT: Draft = {
  name: '',
  businessType: 'cafe',
  ownerName: '',
  vat: false,
  legalName: '',
  taxId: '',
  address: '',
};
const { name: nameSchema, vat: vatSchema, ownerName: ownerNameSchema } = createShopSchema.shape;

type CreateShopStepsProps = {
  /** usesFirstPin คือร้านถูกสร้างจากการกดครั้งก่อน และ PIN ที่กรอกล่าสุดไม่ได้ใช้ */
  onDone: (usesFirstPin: boolean) => void;
};

/** ขั้นที่ 2 ถึง 4 ของการสมัคร ข้อมูลส่งครั้งเดียวตอนจบ */
export function CreateShopSteps({ onDone }: CreateShopStepsProps) {
  const [step, setStep] = useState(2);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { busy, error, run } = useTask();
  const newPin = useNewPin('owner');
  const firstPin = useRef<string | null>(null);

  const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
  const text = (key: 'name' | 'ownerName' | 'legalName' | 'taxId' | 'address') => ({
    value: draft[key],
    onChange: (event: { target: { value: string } }) => change({ [key]: event.target.value }),
    error: errors[key],
  });
  const vat = draft.vat
    ? {
        registered: true as const,
        legalName: draft.legalName,
        taxId: draft.taxId,
        address: draft.address,
      }
    : { registered: false as const, ...(draft.taxId.trim() && { taxId: draft.taxId }) };

  const go = (next: number, found: Record<string, string> = {}) => {
    setErrors(found);
    if (Object.keys(found).length === 0) setStep(next);
  };
  const named = (key: string, message: string | undefined) => (message ? { [key]: message } : {});

  if (step === 2) {
    return (
      <Screen step={2} title="ร้านของคุณ" lead="เลือกประเภทที่ใกล้ที่สุด เปลี่ยนทีหลังได้">
        <Form
          submit="ไปต่อ"
          onSubmit={() => go(3, named('name', fieldErrors(nameSchema.safeParse(draft.name))['']))}
        >
          <TextField label="ชื่อร้าน" autoComplete="organization" {...text('name')} />
          <fieldset className={styles.choices}>
            <legend>ประเภทร้าน</legend>
            {BUSINESS_TYPES.map((type) => (
              <Choice
                key={type}
                title={TYPE_TEXTS[type][0]}
                detail={TYPE_TEXTS[type][1]}
                selected={draft.businessType === type}
                onClick={() => change({ businessType: type })}
              />
            ))}
            <p className={styles.soon}>อาหารนั่งโต๊ะ: เร็ว ๆ นี้</p>
          </fieldset>
        </Form>
      </Screen>
    );
  }

  if (step === 3) {
    return (
      <Screen
        step={3}
        title="ร้านจด VAT แล้วหรือยัง"
        lead="ถ้าไม่แน่ใจ เลือก “ยังไม่จด” ไว้ก่อน เปลี่ยนทีหลังได้"
        onBack={() => go(2)}
      >
        <Form submit="ไปต่อ" onSubmit={() => go(4, fieldErrors(vatSchema.safeParse(vat)))}>
          <fieldset className={styles.choices}>
            <legend>สถานะ VAT</legend>
            <Choice
              title="ยังไม่จด VAT"
              detail="ออกใบเสร็จรับเงินธรรมดา"
              selected={!draft.vat}
              onClick={() => change({ vat: false })}
            />
            <Choice
              title="จด VAT แล้ว"
              detail="แยก VAT ในใบเสร็จและรายงาน"
              selected={draft.vat}
              onClick={() => change({ vat: true })}
            />
          </fieldset>
          {draft.vat && (
            <>
              <TextField label="ชื่อผู้เสียภาษี" {...text('legalName')} />
              <TaxIdField {...text('taxId')} />
              <TextField label="ที่อยู่ตามใบทะเบียน" {...text('address')} />
              <Notice>ร้านที่จด VAT ต้องขออนุมัติเครื่องจากสรรพากรก่อน จึงออกใบกำกับภาษีอย่างย่อจากแอปได้</Notice>
            </>
          )}
          {!draft.vat && (
            <>
              <TaxIdField isOptional {...text('taxId')} />
              <TaxIdNotice />
            </>
          )}
        </Form>
      </Screen>
    );
  }

  const submit = () => {
    const found = named('ownerName', fieldErrors(ownerNameSchema.safeParse(draft.ownerName))['']);
    const pin = newPin.check();
    setErrors(found);
    if (!pin || found.ownerName) return;
    const { name, businessType, ownerName } = draft;
    run(async () => {
      firstPin.current ??= pin;
      let exists = false;
      try {
        await api.createShop({ name, businessType, ownerName, vat, pin });
      } catch (caught) {
        // คำขอก่อนหน้าสำเร็จแล้วแต่คำตอบมาไม่ถึง
        if (!(caught instanceof ApiError && caught.code === 'shop_exists')) throw caught;
        exists = true;
      }
      onDone(exists && firstPin.current !== pin);
    });
  };
  return (
    <Screen
      step={4}
      title="ตั้ง PIN เจ้าของ"
      lead="ใช้เปิดงานของเจ้าของบนเครื่องขาย เช่น ดูรายงานและคืนเงิน"
      onBack={() => go(3)}
    >
      <Form submit="สร้างร้าน" busy={busy} error={error} onSubmit={submit}>
        <TextField
          label="ชื่อของคุณ"
          hint="แสดงบนหน้าเลือกคนขาย"
          autoComplete="name"
          {...text('ownerName')}
        />
        {newPin.fields}
      </Form>
    </Screen>
  );
}
