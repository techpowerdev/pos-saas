import { findVatRate, MoneyError } from '@pos/core';
import { useMemo } from 'react';
import { saleTime } from '../sync/index.ts';

export type TaxInfo = Omit<Parameters<typeof findVatRate>[0], 'soldAt'>;

const HOUR_MS = 3_600_000;

/** `undefined` คือไม่รู้อัตราของวันนี้ */
function currentVatRate(hour: number, tax: TaxInfo): number | null | undefined {
  try {
    return findVatRate({ soldAt: new Date(hour * HOUR_MS), ...tax });
  } catch (error) {
    if (error instanceof MoneyError) return undefined;
    throw error;
  }
}

/** อัตราเปลี่ยนตอนเที่ยงคืนของร้านเท่านั้น จึงหาใหม่ชั่วโมงละครั้งแทนทุกครั้งที่แตะ */
export function useVatRate(tax: TaxInfo): number | null | undefined {
  const hour = Math.floor(saleTime() / HOUR_MS);
  return useMemo(() => currentVatRate(hour, tax), [hour, tax]);
}
