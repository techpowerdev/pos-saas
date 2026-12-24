import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { minify, type Plugin, transformWithOxc } from 'vite';

const source = fileURLToPath(new URL('src/platform/offline/service-worker.ts', import.meta.url));

/** สร้าง `/sw.js` พร้อมรายชื่อไฟล์ทั้งหมดของแอปรุ่นนี้ */
export function serviceWorker(): Plugin {
  return {
    name: 'pos-service-worker',
    apply: 'build',
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const { code } = await transformWithOxc(await readFile(source, 'utf8'), source);
        const hash = createHash('sha256').update(code);
        const files = Object.keys(bundle)
          .filter((name) => !name.endsWith('.map'))
          .sort();
        for (const name of files) {
          const file = bundle[name];
          if (file) hash.update(name).update(file.type === 'chunk' ? file.code : file.source);
        }
        const script = [
          `const __APP_VERSION__ = ${JSON.stringify(hash.digest('hex').slice(0, 16))};`,
          `const __APP_FILES__ = ${JSON.stringify(files.map((name) => `/${name}`))};`,
          code,
        ].join('\n');
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: (await minify('sw.js', script)).code,
        });
      },
    },
  };
}
