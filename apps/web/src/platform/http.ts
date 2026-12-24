import { fromJsonNames, toJsonNames } from '@pos/core';

export type JsonReply = { ok: boolean; status: number; result: unknown };

type Options = { body?: object | undefined; timeoutMs: number };

/** เรียก API และแปลงชื่อช่องให้ทั้งไปและกลับ โยนข้อผิดพลาดเมื่อไปไม่ถึงเซิร์ฟเวอร์หรือคำตอบไม่ใช่ JSON */
export async function fetchJson(
  method: string,
  url: string,
  { body, timeoutMs }: Options,
): Promise<JsonReply> {
  const response = await fetch(url, {
    method,
    signal: AbortSignal.timeout(timeoutMs),
    ...(body && {
      body: JSON.stringify(toJsonNames(body)),
      headers: { 'content-type': 'application/json' },
    }),
  });
  const { ok, status } = response;
  return { ok, status, result: fromJsonNames(await response.json()) };
}
