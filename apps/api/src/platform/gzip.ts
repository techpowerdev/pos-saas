import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { onSendHookHandler } from 'fastify';

const compress = promisify(gzip);

/** ใช้กับเส้นทางที่คำตอบใหญ่เท่านั้น บีบในเธรดอื่น คำขออื่นจึงไม่ต้องรอ */
export const gzipReply: onSendHookHandler = async (request, reply, payload) => {
  reply.header('vary', 'accept-encoding');
  if (typeof payload !== 'string') return payload;
  if (!/\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''))) return payload;
  reply.header('content-encoding', 'gzip');
  return compress(payload);
};
