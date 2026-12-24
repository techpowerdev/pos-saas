// ชั่วคราว: หาสาเหตุที่งานหายหลังบังคับปิดเบราว์เซอร์บน GitHub จะลบก่อนส่งรีวิว
import { execSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../../', import.meta.url).pathname;
const { build, preview } = await import(`${root}node_modules/vite/dist/node/index.js`);
const { chromium } = createRequire(`${root}package.json`)('playwright');
process.env.NODE_ENV = 'production';
const [seconds, workers] = process.argv.slice(2).map(Number);
const outDir = '/tmp/k/out';
await build({ root: `${root}apps/web`, mode: 'storage-test', logLevel: 'error', build: { outDir, emptyOutDir: true } });
const server = await preview({ root: `${root}apps/web`, mode: 'storage-test', logLevel: 'error', build: { outDir }, preview: { port: 0 } });
const url = `http://localhost:${new URL(server.resolvedUrls.local[0]).port}/storage-test.html`;
const out = '/tmp/k/evidence';
mkdirSync(out, { recursive: true });
const sh = (command) => spawnSync('sh', ['-c', command]).stdout.toString();
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
  return c >>> 0;
});
const crc32c = (bytes) => (bytes.reduce((c, b) => crcTable[(c ^ b) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
/** หาบันทึกแรกที่เสียในไฟล์ log ของ LevelDB */
function checkLog(file) {
  const b = readFileSync(file);
  let p = 0;
  let good = 0;
  while (p + 7 <= b.length) {
    if (32768 - (p % 32768) < 7) { p += 32768 - (p % 32768); continue; }
    const length = b.readUInt16LE(p + 4);
    const end = p + 7 + length;
    if (end > b.length) return `ท้ายไฟล์ขาดที่ ${p} จาก ${b.length} ต้องการถึง ${end}`;
    const c = crc32c(b.subarray(p + 6, end));
    const masked = (((c >>> 15) | (c << 17)) + 0xa282ead8) >>> 0;
    if (masked !== b.readUInt32LE(p)) return `เสียกลางไฟล์ที่ ${p} จาก ${b.length} หลังบันทึกที่ดี ${good} รายการ หัวบอกยาว ${length} แต่ที่ ${p + 7} เป็น ${b.subarray(p + 7, p + 21).toString('hex')}`;
    good += 1;
    p = end;
  }
  return `ดีทั้งไฟล์ ${good} รายการ`;
}
const checkLogs = (dir) => sh(`ls ${dir}/Default/IndexedDB/*/*.log 2>/dev/null`).split('\n').filter(Boolean).map((f) => `${f.split('/').pop()}: ${checkLog(f)}`).join('\n');
const browsers = {
  playwright: {},
  'chrome-leveldb': { channel: 'chrome' },
  'chrome-default': { channel: 'chrome', ignoreDefaultArgs: ['--disable-field-trial-config'] },
};
const list = (dir) => sh(`cd ${dir}/Default 2>/dev/null && find IndexedDB WebStorage -printf '%p %s %TT %i\\n' | sort`);
const end = Date.now() + seconds * 1000;
let kills = 0;
let lost = 0;
let torn = 0;
let version = '';
let files = '';
console.log(sh('df -h /tmp; free -m; nproc; uname -a'));

async function work() {
  while (Date.now() < end) {
    const profile = mkdtempSync('/tmp/k/p-');
    const logs = [];
    let context;
    let page;
    const open = async () => {
      const log = `${profile}.log`;
      rmSync(log, { force: true });
      context = await chromium.launchPersistentContext(profile, {
        ...browsers[process.env.BROWSER],
        args: ['--enable-logging', `--log-file=${log}`, '--vmodule=*indexed_db*=3,*quota*=3,*leveldb*=3'],
      });
      logs.push(log);
      version = context.browser()?.version() ?? version;
      context.setDefaultTimeout(20_000);
      page = await context.newPage();
      page.on('console', (message) => appendFileSync(log, `console ${message.text()}\n`));
      await page.goto(url);
      await page.getByText('พร้อมทดสอบ').waitFor();
    };
    await open();
    for (let round = 1; round <= 20 && Date.now() < end; round += 1) {
      const session = await context.browser().newBrowserCDPSession();
      const { processInfo } = await session.send('SystemInfo.getProcessInfo');
      const { id } = processInfo.find(({ type }) => type === 'browser');
      await page.evaluate(async () => {
        const database = await storageTest.openCurrentDevice();
        await storageTest.recordOperations(database, [storageTest.testSale(crypto.randomUUID())]);
      });
      const closed = context.waitForEvent('close');
      process.kill(id, 'SIGKILL');
      await closed;
      kills += 1;
      const alive = sh(`pgrep -af -- '--user-data-dir=${profile}' | cut -c1-120`);
      const before = `${profile}.before`;
      rmSync(before, { recursive: true, force: true });
      mkdirSync(before);
      for (const part of ['IndexedDB', 'WebStorage']) {
        if (existsSync(`${profile}/Default/${part}`)) cpSync(`${profile}/Default/${part}`, `${before}/Default/${part}`, { recursive: true, preserveTimestamps: true });
      }
      const previousLog = existsSync(`${profile}.log`) ? readFileSync(`${profile}.log`) : '';
      const beforeList = list(profile);
      const checked = checkLogs(before);
      if (checked.includes('ขาด')) torn += 1;
      files = beforeList;
      await open();
      const count = await page.evaluate(async () => {
        const database = await storageTest.openCurrentDevice();
        if (!database) return -1;
        const pending = await storageTest.readPending(database, 100_000);
        database.close();
        return pending.length;
      });
      if (count !== round) {
        lost += 1;
        const target = `${out}/${process.env.SHARD}-${lost}`;
        mkdirSync(target, { recursive: true });
        const after = list(profile);
        const report = `หาย รอบ ${round} เหลือ ${count}\nโปรเซสค้าง:\n${alive}\nตรวจ log ก่อนเปิด:\n${checked}\nก่อนเปิด:\n${beforeList}\nหลังเปิด:\n${after}\nLOG:\n${sh(`tail -n 50 ${profile}/Default/IndexedDB/*/LOG*`)}`;
        console.log(report);
        writeFileSync(`${target}/report.txt`, report);
        writeFileSync(`${target}/browser-before.log`, previousLog);
        if (existsSync(`${profile}.log`)) cpSync(`${profile}.log`, `${target}/browser-after.log`);
        cpSync(before, `${target}/before`, { recursive: true });
        cpSync(`${profile}/Default/IndexedDB`, `${target}/after-IndexedDB`, { recursive: true });
        break;
      }
    }
    await context.close().catch(() => {});
    rmSync(profile, { recursive: true, force: true });
  }
}
await Promise.all(Array.from({ length: workers }, work));
console.log(`ผล ${process.env.BROWSER} ${version} ปิด ${kills} หาย ${lost} ท้ายไฟล์ขาดหลังปิด ${torn}\n${files}`);
await server.close();
process.exit(0);
