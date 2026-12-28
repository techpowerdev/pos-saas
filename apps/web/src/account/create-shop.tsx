import { BUSINESS_TYPES, type CreateShop, createShopSchema } from '@pos/core';
import { useRef, useState } from 'react';
import { Button, Checkbox, Notice, TextField } from '../platform/index.ts';
import styles from './account.module.css';
import { ApiError, api } from './api.ts';
import { Choice } from './choice.tsx';
import legalStyles from './legal.module.css';
import { LegalLinks } from './legal-document.tsx';
import { useNewPin } from './new-pin.tsx';
import { Form, fieldErrors, Screen, useTask } from './screen.tsx';
import { TaxIdField, TaxIdNotice } from './tax-id-field.tsx';
import { BUSINESS_TYPE_TEXTS } from './texts.ts';
import { useLegal } from './use-legal.ts';

type Draft = Pick<CreateShop, 'name' | 'businessType' | 'ownerName' | 'idCardName'> & {
  vat: boolean;
  legalName: string;
  taxId: string;
  address: string;
};
const EMPTY_DRAFT: Draft = {
  name: '',
  businessType: 'cafe',
  ownerName: '',
  idCardName: '',
  vat: false,
  legalName: '',
  taxId: '',
  address: '',
};
const shopFields = createShopSchema.shape;

/** ข้อตกลงที่หน้านี้ถืออยู่เก่าแล้ว */
const LEGAL_CODES = ['legal_changed', 'signup_closed'];

export type OwnShop = { id: string; name: string };

type CreateShopStepsProps = {
  /** usesFirstPin คือร้านถูกสร้างจากการกดครั้งก่อน และ PIN ที่กรอกล่าสุดไม่ได้ใช้ */
  onDone: (shop: OwnShop, usesFirstPin: boolean) => void;
  /** เคยมีร้านแล้ว แต่เบอร์เดิมใช้ไม่ได้ */
  onRecover: () => void;
};

/** ขั้นที่ 2 ถึง 4 ของการสมัคร ข้อมูลส่งครั้งเดียวตอนจบ */
export function CreateShopSteps({ onDone, onRecover }: CreateShopStepsProps) {
  const [step, setStep] = useState(2);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { busy, error, run } = useTask();
  const newPin = useNewPin('owner');
  const firstPin = useRef<string | null>(null);
  const { legal, busy: loadingLegal, error: legalError, load: loadLegal } = useLegal();
  const [accepted, setAccepted] = useState(false);

  const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
  const text = (key: 'name' | 'ownerName' | 'idCardName' | 'legalName' | 'taxId' | 'address') => ({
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

  if (legal?.signupOpen === false) {
    return (
      <Screen
        title="ยังไม่เปิดรับสมัคร"
        lead="เรากำลังเตรียมข้อตกลงการใช้งาน กรุณากลับมาใหม่ภายหลัง ร้านที่สมัครแล้วใช้งานได้ตามปกติ"
      >
        <Button variant="next" onClick={loadLegal}>
          ลองใหม่
        </Button>
      </Screen>
    );
  }

  if (step === 2) {
    return (
      <Screen step={2} title="ร้านของคุณ" lead="เลือกประเภทที่ใกล้ที่สุด เปลี่ยนทีหลังได้">
        <Form
          submit="ไปต่อ"
          onSubmit={() =>
            go(3, named('name', fieldErrors(shopFields.name.safeParse(draft.name))['']))
          }
        >
          <TextField
            label="ชื่อร้าน"
            hint="ชื่อนี้อยู่บนใบเสร็จ เปลี่ยนทีหลังได้"
            autoComplete="organization"
            {...text('name')}
          />
          <fieldset className={styles.choices}>
            <legend>ประเภทร้าน</legend>
            {BUSINESS_TYPES.map((type) => (
              <Choice
                key={type}
                title={BUSINESS_TYPE_TEXTS[type].name}
                detail={BUSINESS_TYPE_TEXTS[type].detail}
                selected={draft.businessType === type}
                onClick={() => change({ businessType: type })}
              />
            ))}
            <p className={styles.soon}>อาหารนั่งโต๊ะ: เร็ว ๆ นี้</p>
          </fieldset>
        </Form>
        <Button variant="plain" onClick={onRecover}>
          มีร้านอยู่แล้ว แต่เบอร์เดิมใช้ไม่ได้
        </Button>
      </Screen>
    );
  }

  if (step === 3) {
    return (
      <Screen
        step={3}
        title="ร้านจด VAT แล้วหรือยัง"
        lead="ถ้าไม่แน่ใจ เลือก “ยังไม่จด” ไว้ก่อน เปลี่ยนทีหลังได้ในแท็บ “ร้าน”"
        onBack={() => go(2)}
      >
        <Form submit="ไปต่อ" onSubmit={() => go(4, fieldErrors(shopFields.vat.safeParse(vat)))}>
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
    const found = fieldErrors(
      createShopSchema.pick({ ownerName: true, idCardName: true }).safeParse({
        ownerName: draft.ownerName,
        idCardName: draft.idCardName,
      }),
    );
    const pin = newPin.check();
    if (legal?.current && !accepted) found.accepted = 'ติ๊กช่องนี้เพื่อยอมรับก่อนสร้างร้าน';
    setErrors(found);
    if (!legal || !pin || Object.keys(found).length > 0) return;
    const legalEdition = legal.current?.edition;
    const { name, businessType, ownerName, idCardName } = draft;
    run(async () => {
      firstPin.current ??= pin;
      let shop: OwnShop | null | undefined;
      let exists = false;
      try {
        shop = await api.createShop({
          name,
          businessType,
          ownerName,
          idCardName,
          vat,
          pin,
          legalEdition,
        });
      } catch (caught) {
        if (caught instanceof ApiError && LEGAL_CODES.includes(caught.code)) {
          // สิ่งที่ยอมรับไว้ไม่ใช่ฉบับที่ใช้อยู่แล้ว ต้องอ่านและติ๊กใหม่
          setAccepted(false);
          loadLegal();
        }
        // คำขอก่อนหน้าสำเร็จแล้วแต่คำตอบมาไม่ถึง
        if (!(caught instanceof ApiError && caught.code === 'shop_exists')) throw caught;
        exists = true;
        shop = (await api.me()).owner?.shop;
        if (!shop) throw caught;
      }
      onDone(shop, exists && firstPin.current !== pin);
    });
  };
  return (
    <Screen
      step={4}
      title="ตั้ง PIN เจ้าของ"
      lead="ใช้เปิดงานของเจ้าของบนเครื่องขาย เช่น ดูรายงานและคืนเงิน"
      onBack={() => go(3)}
    >
      <Form submit="สร้างร้าน" busy={busy} disabled={!legal} error={error} onSubmit={submit}>
        <TextField
          label="ชื่อที่แสดงบนเครื่องขาย"
          hint="ใช้ชื่อเล่นได้ คนขายเห็นชื่อนี้"
          autoComplete="nickname"
          {...text('ownerName')}
        />
        <TextField
          label="ชื่อ-นามสกุลตามบัตรประชาชน"
          hint="ใช้ยืนยันว่าเป็นคุณ ถ้าเบอร์นี้หายและต้องขอร้านคืน คนขายไม่เห็นชื่อนี้"
          autoComplete="name"
          {...text('idCardName')}
        />
        {newPin.fields}
        {legal?.current && (
          <section className={legalStyles.accept}>
            <h2>อ่านก่อนยอมรับ</h2>
            <LegalLinks edition={legal.current} />
            <Checkbox
              label="ฉันเป็นเจ้าของหรือมีอำนาจทำแทนร้าน ยอมรับข้อตกลงทั้งสองฉบับ และได้อ่านนโยบายความเป็นส่วนตัวแล้ว"
              checked={accepted}
              error={accepted ? undefined : errors.accepted}
              onChange={setAccepted}
            />
          </section>
        )}
        {loadingLegal && <p role="status">กำลังโหลดข้อตกลง</p>}
        {legalError && (
          <>
            <Notice tone="error">โหลดข้อตกลงไม่ได้ จึงยังสร้างร้านไม่ได้ {legalError}</Notice>
            <Button onClick={loadLegal}>โหลดข้อตกลงอีกครั้ง</Button>
          </>
        )}
      </Form>
    </Screen>
  );
}
