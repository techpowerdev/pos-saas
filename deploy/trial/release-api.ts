import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

/** build image และเริ่มเครื่องใหม่บน Render ใช้เวลาหลายนาที */
const DEADLINE_MS = 20 * 60_000;
const CHECK_EVERY_MS = 10_000;

const { RENDER_DEPLOY_HOOK, API_URL, GITHUB_SHA } = z
  .object({ RENDER_DEPLOY_HOOK: z.url(), API_URL: z.url(), GITHUB_SHA: z.string().min(1) })
  .parse(process.env);

async function runningCommit(): Promise<unknown> {
  try {
    const response = await fetch(new URL('/healthz', API_URL), {
      signal: AbortSignal.timeout(90_000),
    });
    return z.object({ commit: z.string() }).parse(await response.json()).commit;
  } catch {
    // เครื่องกำลังตื่นหรือกำลังสลับรุ่น
    return undefined;
  }
}

const hook = new URL(RENDER_DEPLOY_HOOK);
hook.searchParams.set('ref', GITHUB_SHA);
const started = await fetch(hook, { method: 'POST' });
// ห้ามพิมพ์ที่อยู่ เพราะมีกุญแจอยู่ในนั้น
if (!started.ok) throw new Error(`Render ไม่รับคำสั่งปล่อย (${started.status})`);

const deadline = Date.now() + DEADLINE_MS;
while ((await runningCommit()) !== GITHUB_SHA) {
  if (Date.now() > deadline) {
    throw new Error('API ยังไม่เป็นรุ่นนี้ในเวลาที่กำหนด ดู log ของ Render หน้าเว็บยังเป็นรุ่นเดิม');
  }
  await sleep(CHECK_EVERY_MS);
}
console.log('API เป็นรุ่นนี้แล้ว');
