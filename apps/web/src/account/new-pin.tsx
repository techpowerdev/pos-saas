import { PIN_LENGTHS, pinSchema, type StaffRole } from '@pos/core';
import { useState } from 'react';
import { TextField } from '../platform/index.ts';
import { fieldErrors, onlyDigits } from './screen.tsx';

/** PIN ใหม่ใส่สองครั้ง คืน null เมื่อยังใช้ไม่ได้ และแสดงจุดที่ผิดหลังกดส่ง */
export function useNewPin(role: StaffRole) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<{ pin?: string | undefined; again?: string | undefined }>(
    {},
  );
  const length = PIN_LENGTHS[role];

  const check = (): string | null => {
    const invalid = fieldErrors(pinSchema(role).safeParse(pin))[''];
    const next = {
      pin: invalid,
      again: !invalid && pin !== again ? 'PIN สองช่องไม่ตรงกัน' : undefined,
    };
    setErrors(next);
    return next.pin || next.again ? null : pin;
  };

  const field = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    error?: string,
  ) => (
    <TextField
      label={label}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      value={value}
      onChange={(event) => onChange(onlyDigits(event.target.value, length))}
      error={error}
    />
  );
  const fields = (
    <>
      {field(`PIN ใหม่ ${length} หลัก`, pin, setPin, errors.pin)}
      {field('ใส่ PIN ใหม่อีกครั้ง', again, setAgain, errors.again)}
    </>
  );
  return { fields, check };
}
