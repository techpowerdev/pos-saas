import {
  type AcceptRevoked,
  acceptRevokedResultSchema,
  type QuarantineQuery,
  quarantineDetailSchema,
  quarantinePageSchema,
  quarantineResultSchema,
  type ResolveQuarantine,
} from '@pos/core';

/** ทางไปเซิร์ฟเวอร์ด้วยสิทธิ์เจ้าของ กลุ่ม account เป็นคนส่งมาให้ */
export type OwnerConnection = {
  request: <T>(
    schema: { parse(value: unknown): T },
    method: string,
    url: string,
    body?: object,
    timeoutMs?: number,
  ) => Promise<T>;
  /** ข้อความภาษาไทยของข้อผิดพลาดใด ๆ */
  messageOf: (error: unknown) => string;
};

/** งานที่รออยู่ถูกตรวจตามในคำขอเดียวกัน จึงอาจนานกว่าคำขออื่น */
const RESOLVE_TIMEOUT_MS = 30_000;
const PATH = '/v1/sync/quarantine';

export function createQuarantineClient({ request }: Pick<OwnerConnection, 'request'>) {
  return {
    list: ({ deviceId, cursor }: QuarantineQuery) => {
      const query = new URLSearchParams({
        ...(deviceId && { device_id: deviceId }),
        ...(cursor && { cursor }),
      });
      return request(quarantinePageSchema, 'GET', query.size > 0 ? `${PATH}?${query}` : PATH);
    },
    detail: (id: string) => request(quarantineDetailSchema, 'GET', `${PATH}/${id}`),
    resolve: (id: string, decision: ResolveQuarantine) =>
      request(
        quarantineResultSchema,
        'POST',
        `${PATH}/${id}/resolve`,
        decision,
        RESOLVE_TIMEOUT_MS,
      ),
    acceptRevoked: (target: AcceptRevoked) =>
      request(
        acceptRevokedResultSchema,
        'POST',
        `${PATH}/accept-revoked`,
        target,
        RESOLVE_TIMEOUT_MS,
      ),
  };
}
export type QuarantineClient = ReturnType<typeof createQuarantineClient>;
