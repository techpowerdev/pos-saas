import {
  type AuditQuery,
  auditPageSchema,
  type ChangePhone,
  type CheckRecovery,
  type CompleteRecovery,
  type CreateMembershipNotice,
  type CreateShop,
  createdShopSchema,
  deviceProfileSchema,
  enrolledSchema,
  enrollmentCodeSchema,
  type LinkRecovery,
  legalStatusSchema,
  membershipSchema,
  meSchema,
  type NewPhoneCode,
  type OpenRecovery,
  operatorLegalSchema,
  operatorMembershipsSchema,
  operatorRecoveriesSchema,
  operatorRecoveryDetailSchema,
  operatorShopDetailSchema,
  otpChallengeSchema,
  ownerIdCardNameSchema,
  ownerPhoneSchema,
  type PublishLegal,
  type RecordMembershipPayment,
  recoveryCompletedSchema,
  recoveryStatusSchema,
  registerListSchema,
  registerSchema,
  type SettleObjection,
  type ShopPromptpay,
  type ShopTaxProfile,
  settledRecoverySchema,
  shopLegalSchema,
  shopNameSchema,
  shopPromptpaySchema,
  shopSettingsSchema,
  shopSetupSchema,
  signInResultSchema,
  staffListSchema,
  staffSchema,
  taxProfileSchema,
  toJsonNames,
  type UpdateShopSettings,
  type VatChange,
  type VatDetailsUpdate,
} from '@pos/core';
import { fetchJson } from '../platform/index.ts';
import { LocalError } from '../sync/index.ts';
import { deviceStore } from './device-store.ts';
import { OUTDATED_BROWSER_TEXT } from './texts.ts';

export class ApiError extends Error {
  override name = 'ApiError';
  /** offline คือไปไม่ถึงเซิร์ฟเวอร์ หรือเซิร์ฟเวอร์ใช้งานไม่ได้ชั่วคราว */
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** เซิร์ฟเวอร์ยังไม่ได้ทำตามคำขอ เครื่องขายจึงใช้ข้อมูลในเครื่องแทนได้ */
export const canWorkLocally = (error: unknown): boolean =>
  error instanceof ApiError && ['offline', 'shop_busy'].includes(error.code);

const offline = () => new ApiError('offline', 'ต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองใหม่');

/** ข้อความที่แสดงได้ของข้อผิดพลาดใด ๆ */
export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (!(error instanceof LocalError)) return 'ทำรายการไม่สำเร็จ กรุณาลองใหม่อีกครั้ง';
  if (error.code === 'browser_outdated') return OUTDATED_BROWSER_TEXT;
  return error.code === 'storage_full'
    ? 'พื้นที่ในเครื่องเต็ม กรุณาลบไฟล์ที่ไม่ใช้แล้วลองใหม่'
    : 'ใช้ที่เก็บข้อมูลในเครื่องไม่ได้ กรุณาปิดแล้วเปิดแอปใหม่';
}

type Schema<T> = { parse(value: unknown): T };
const done: Schema<void> = { parse: () => undefined };

/** 5xx ที่ API ตั้งใจตอบ นอกนั้นคือเซิร์ฟเวอร์หรือฐานข้อมูลใช้งานไม่ได้ เครื่องต้องทำงานเองต่อได้ */
const EXPECTED_5XX = ['sms_failed', 'try_again', 'shop_busy'];

/** ร้านที่จอของแท็บนี้แสดงอยู่ คุกกี้ใช้ร่วมกันทุกแท็บ จึงอาจเป็นของร้านอื่นไปแล้ว (A9) */
let shownShopId: string | null = null;
let onShopChanged = () => {};

/** บอกว่าจอแสดงร้านไหน `null` คือยังไม่ได้อยู่ในร้าน */
export function setShownShop(shopId: string | null, onChanged: () => void): void {
  shownShopId = shopId;
  onShopChanged = onChanged;
}

async function send<T>(
  schema: Schema<T>,
  method: string,
  url: string,
  body?: object,
  timeoutMs = 15_000,
  shopId = shownShopId,
): Promise<T> {
  const headers = shopId === null ? undefined : { 'x-shown-shop-id': shopId };
  const response = await fetchJson(method, url, { body, timeoutMs, headers }).catch(() => {
    throw offline();
  });
  const { result } = response;
  if (response.ok) return schema.parse(result);
  const { code, message } = result as { code?: string; message?: string };
  if (response.status >= 500 && !EXPECTED_5XX.includes(code ?? '')) throw offline();
  // บันทึกไม่ได้ก็ยังต้องบอกว่าเครื่องถูกถอด
  if (code === 'device_revoked') await deviceStore.markRevoked().catch(() => {});
  // จออาจเปลี่ยนร้านไปแล้วระหว่างรอคำตอบ
  if (code === 'shop_changed' && shopId === shownShopId) onShopChanged();
  throw new ApiError(code ?? 'unknown', message ?? messageOf(null));
}

let ending: Promise<void> | null = null;
/** รวมคำสั่งที่ซ้อนกันเป็นครั้งเดียว คำตอบที่มาช้าจึงไม่ลบ session ที่เพิ่งเริ่มใหม่ */
const logout = () => {
  ending ??= send(done, 'POST', '/v1/auth/logout', undefined, 5000)
    .then(() => deviceStore.setOwnerMustEnd(false))
    .finally(() => {
      ending = null;
    });
  return ending;
};

/** ล็อกหน้าจอตอนไม่มีเน็ตแล้ว สิทธิ์เจ้าของต้องจบก่อนคำขออื่นเมื่อเน็ตกลับมา */
const call: typeof send = async (schema, method, url, body, timeoutMs, shopId) => {
  if (deviceStore.ownerMustEnd()) await logout();
  return send(schema, method, url, body, timeoutMs, shopId);
};

export const api = {
  /** ให้กลุ่มอื่นเรียก API ของตัวเอง */
  request: call,
  me: () => call(meSchema, 'GET', '/v1/me'),
  requestOtp: (phone: string) => call(otpChallengeSchema, 'POST', '/v1/auth/otp', { phone }),
  verifyOtp: (challengeId: string, code: string) =>
    call(signInResultSchema, 'POST', '/v1/auth/otp/verify', { challengeId, code }),
  restorePhone: (challengeId: string, code: string) =>
    call(done, 'POST', '/v1/auth/phone-restore', { challengeId, code }),
  idCardName: () => call(ownerIdCardNameSchema, 'GET', '/v1/owner-id-card-name'),
  updateIdCardName: (name: string) =>
    call(ownerIdCardNameSchema, 'PUT', '/v1/owner-id-card-name', { name }),
  ownerPhone: () => call(ownerPhoneSchema, 'GET', '/v1/owner-phone'),
  currentPhoneCode: () => call(otpChallengeSchema, 'POST', '/v1/owner-phone/current-code'),
  newPhoneCode: (input: NewPhoneCode) =>
    call(otpChallengeSchema, 'POST', '/v1/owner-phone/new-code', input),
  changePhone: (input: ChangePhone) =>
    call(ownerPhoneSchema, 'POST', '/v1/owner-phone/change', input),
  recovery: () => call(recoveryStatusSchema, 'GET', '/v1/recoveries/current'),
  recoveryCode: (phone: string) =>
    call(otpChallengeSchema, 'POST', '/v1/recoveries/code', { phone }),
  openRecovery: (codes: OpenRecovery) =>
    call(recoveryStatusSchema, 'POST', '/v1/recoveries', codes),
  openRecoveryWithoutDevice: () =>
    call(recoveryStatusSchema, 'POST', '/v1/recoveries/without-device'),
  cancelRecovery: () => call(recoveryStatusSchema, 'POST', '/v1/recoveries/cancel'),
  objectRecovery: (id: string) => call(recoveryStatusSchema, 'POST', `/v1/recoveries/${id}/object`),
  completeRecovery: (input: CompleteRecovery) =>
    call(recoveryCompletedSchema, 'POST', '/v1/recoveries/complete', input),
  operatorRecoveries: async () =>
    (await call(operatorRecoveriesSchema, 'GET', '/v1/operator/recoveries')).recoveries,
  operatorRecovery: (id: string) =>
    call(operatorRecoveryDetailSchema, 'GET', `/v1/operator/recoveries/${id}`),
  linkRecovery: (id: string, input: LinkRecovery) =>
    call(operatorRecoveryDetailSchema, 'POST', `/v1/operator/recoveries/${id}/link`, input),
  checkRecovery: (id: string, input: CheckRecovery) =>
    call(operatorRecoveryDetailSchema, 'POST', `/v1/operator/recoveries/${id}/check`, input),
  recoveryApprovalCode: () =>
    call(otpChallengeSchema, 'POST', '/v1/operator/recoveries/approval-code'),
  approveRecovery: (id: string, codes: OpenRecovery) =>
    call(operatorRecoveryDetailSchema, 'POST', `/v1/operator/recoveries/${id}/approve`, codes),
  rejectRecovery: (id: string, reason: string) =>
    call(done, 'POST', `/v1/operator/recoveries/${id}/reject`, { reason }),
  settleRecovery: (id: string, input: SettleObjection) =>
    call(settledRecoverySchema, 'POST', `/v1/operator/recoveries/${id}/settle`, input),
  /** รอไม่นาน เพราะตรวจในเครื่องแทนได้ */
  ownerPin: (staffId: string, pin: string) =>
    call(done, 'POST', '/v1/auth/pin', { staffId, pin }, 5000),
  /** จบสิทธิ์เจ้าของ ถ้าไม่มีเน็ตจะจบก่อนคำขอถัดไป */
  async endOwner() {
    deviceStore.setOwnerMustEnd(true);
    await logout().catch(() => {});
  },
  legal: () => call(legalStatusSchema, 'GET', '/v1/legal'),
  createShop: (shop: CreateShop) => call(createdShopSchema, 'POST', '/v1/shops', shop),
  /** `shopId` คือร้านที่จะแสดงต่อจากนี้ ถ้าไม่ใส่คือร้านที่จอแสดงอยู่ */
  device: (shopId?: string) =>
    call(deviceProfileSchema, 'GET', '/v1/device', undefined, undefined, shopId),
  async enroll(target: { code: string } | { registerId: string }) {
    await deviceStore.requireReady();
    const body = { ...target, label: deviceLabel() };
    await deviceStore.enroll(await call(enrolledSchema, 'POST', '/v1/devices/enroll', body));
  },
  registers: async () => (await call(registerListSchema, 'GET', '/v1/registers')).registers,
  addRegister: (name: string) => call(registerSchema, 'POST', '/v1/registers', { name }),
  setTakesPayment: (id: string, takesPayment: boolean) =>
    call(done, 'PATCH', `/v1/registers/${id}`, { takesPayment }),
  enrollmentCode: (registerId: string) =>
    call(enrollmentCodeSchema, 'POST', '/v1/devices/enrollment-codes', { registerId }),
  revokeDevice: (id: string) => call(done, 'POST', `/v1/devices/${id}/revoke`),
  /** รวมคนที่เลิกใช้แล้ว เพราะหน้าประวัติยังต้องเลือกดูได้ */
  staff: async () => (await call(staffListSchema, 'GET', '/v1/staff?include_archived=true')).staff,
  addStaff: (person: { name: string; pin: string }) =>
    call(staffSchema, 'POST', '/v1/staff', person),
  updateStaff: (id: string, change: { pin: string } | { archived: true }) =>
    call(staffSchema, 'PATCH', `/v1/staff/${id}`, change),
  shopLegal: () => call(shopLegalSchema, 'GET', '/v1/shop/legal'),
  shopSettings: () => call(shopSettingsSchema, 'GET', '/v1/shop/settings'),
  updateShopSettings: (change: UpdateShopSettings) =>
    call(shopSettingsSchema, 'PATCH', '/v1/shop/settings', change),
  shopSetup: () => call(shopSetupSchema, 'GET', '/v1/shop/setup'),
  promptpay: async () => (await call(shopPromptpaySchema, 'GET', '/v1/shop/promptpay')).promptpay,
  updatePromptpay: async (promptpay: ShopPromptpay['promptpay']) =>
    (await call(shopPromptpaySchema, 'PUT', '/v1/shop/promptpay', { promptpay })).promptpay,
  shopName: () => call(shopNameSchema, 'GET', '/v1/shop/name'),
  updateShopName: (name: string) => call(shopNameSchema, 'PUT', '/v1/shop/name', { name }),
  taxProfile: () => call(taxProfileSchema, 'GET', '/v1/shop/tax-profile'),
  updateTaxId: (taxId: ShopTaxProfile['taxId']) =>
    call(taxProfileSchema, 'PUT', '/v1/shop/tax-profile', { taxId }),
  updateVatDetails: (change: VatDetailsUpdate) =>
    call(taxProfileSchema, 'PATCH', '/v1/shop/vat-details', change),
  scheduleVat: (change: VatChange) => call(taxProfileSchema, 'PUT', '/v1/shop/vat-change', change),
  cancelVatChange: (effectiveFrom: string) =>
    call(taxProfileSchema, 'POST', '/v1/shop/vat-change/cancel', { effectiveFrom }),
  membership: () => call(membershipSchema, 'GET', '/v1/shop/membership'),
  notifyTransfer: (notice: CreateMembershipNotice) =>
    call(membershipSchema, 'POST', '/v1/shop/membership/notices', notice),
  cancelNotice: (id: string) =>
    call(membershipSchema, 'POST', `/v1/shop/membership/notices/${id}/cancel`),
  operatorMemberships: (search: string) =>
    call(
      operatorMembershipsSchema,
      'GET',
      `/v1/operator/memberships?${new URLSearchParams({ search })}`,
    ),
  operatorLegal: () => call(operatorLegalSchema, 'GET', '/v1/operator/legal-editions'),
  publishLegal: (edition: PublishLegal) =>
    call(operatorLegalSchema, 'POST', '/v1/operator/legal-editions', edition),
  operatorShop: (shopId: string) =>
    call(operatorShopDetailSchema, 'GET', `/v1/operator/shops/${shopId}`),
  confirmNotice: (shopId: string, id: string) =>
    call(operatorShopDetailSchema, 'POST', `/v1/operator/shops/${shopId}/notices/${id}/confirm`),
  rejectNotice: (shopId: string, id: string, reason: string) =>
    call(operatorShopDetailSchema, 'POST', `/v1/operator/shops/${shopId}/notices/${id}/reject`, {
      reason,
    }),
  recordPayment: (shopId: string, payment: RecordMembershipPayment) =>
    call(operatorShopDetailSchema, 'POST', `/v1/operator/shops/${shopId}/payments`, payment),
  voidPayment: (shopId: string, id: string, reason: string) =>
    call(operatorShopDetailSchema, 'POST', `/v1/operator/shops/${shopId}/payments/${id}/void`, {
      reason,
    }),
  auditLogs: (query: AuditQuery) => {
    const filled = Object.entries(query).filter(([, value]) => value !== undefined);
    const names = toJsonNames(Object.fromEntries(filled)) as Record<string, string>;
    return call(auditPageSchema, 'GET', `/v1/audit-logs?${new URLSearchParams(names)}`);
  },
};

/** ให้เจ้าของจำได้ว่าเป็นเครื่องไหน เช่น "Android Chrome" */
function deviceLabel(): string {
  const agent = navigator.userAgent;
  const system = /Android|iPhone|iPad|Windows|Macintosh|CrOS|Linux/.exec(agent)?.[0] ?? 'เครื่อง';
  const browser = /Edg|SamsungBrowser|Firefox|Chrome|Safari/.exec(agent)?.[0] ?? '';
  const names: Record<string, string> = { Macintosh: 'Mac', CrOS: 'Chromebook', Edg: 'Edge' };
  return [system, browser]
    .map((name) => names[name] ?? name)
    .join(' ')
    .trim();
}
