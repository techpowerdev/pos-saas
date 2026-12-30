import { defineConfig } from 'vitest/config';
import { SizeSequencer } from './scripts/lib/shards.ts';

export default defineConfig({
  test: {
    sequence: { sequencer: SizeSequencer },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.{ts,tsx}', '{deploy,scripts}/**/*.test.ts'],
        },
      },
      {
        // ต้องติดตั้งเบราว์เซอร์ก่อนด้วย npx playwright install chromium
        test: {
          name: 'ui',
          include: ['tests/ui/**/*.test.ts'],
          exclude: ['tests/ui/**/*-speed.test.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        // วัดความเร็วหลังชุด ui จบ จะได้ไม่แย่งซีพียูกับเบราว์เซอร์ของไฟล์อื่น
        test: {
          name: 'ui-speed',
          include: ['tests/ui/**/*-speed.test.ts'],
          sequence: { groupOrder: 1 },
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        // ต้องมี Docker และ build image ไว้ก่อนด้วย docker compose build
        test: {
          name: 'image',
          include: ['tests/image/**/*.test.ts'],
          globalSetup: 'tests/image/setup.ts',
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
