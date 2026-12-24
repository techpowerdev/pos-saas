import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const APP_PORT = '3900';
export const DB_PORT = '5900';
export const baseUrl = `http://127.0.0.1:${APP_PORT}`;

/** ใช้ชื่อโปรเจกต์และพอร์ตแยก เพื่อไม่ให้ชุดทดสอบลบข้อมูลที่ผู้พัฒนาลองค้างไว้ */
export async function compose(...args: string[]): Promise<string> {
  const { stdout } = await run('docker', ['compose', '-p', 'pos-image-test', ...args], {
    env: { ...process.env, APP_PORT, DB_PORT },
  });
  return stdout.trim();
}
