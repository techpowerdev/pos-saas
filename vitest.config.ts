import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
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
