import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { minify, type Plugin, transformWithOxc } from 'vite';

const source = fileURLToPath(new URL('src/platform/offline/service-worker.ts', import.meta.url));

const sha256 = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');

/** สร้าง `/sw.js` พร้อมรายชื่อและลายนิ้วมือของไฟล์ทั้งหมดของแอปรุ่นนี้ */
export function serviceWorker(): Plugin {
  return {
    name: 'pos-service-worker',
    apply: 'build',
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const { code } = await transformWithOxc(await readFile(source, 'utf8'), source);
        const files = Object.fromEntries(
          Object.values(bundle)
            .filter(({ fileName }) => !fileName.endsWith('.map'))
            .map((file) => [
              `/${file.fileName}`,
              sha256(file.type === 'chunk' ? file.code : file.source),
            ])
            .sort(([a = ''], [b = '']) => (a < b ? -1 : 1)),
        );
        const version = sha256(code + JSON.stringify(files)).slice(0, 16);
        const script = [
          `const __APP_VERSION__ = ${JSON.stringify(version)};`,
          `const __APP_FILES__ = ${JSON.stringify(files)};`,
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
