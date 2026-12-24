import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { serviceWorker } from './service-worker-plugin.ts';

const API_URL = 'http://localhost:3000';

export default defineConfig(({ mode }) => ({
  plugins: [react(), serviceWorker()],
  server: { proxy: { '/v1': API_URL, '/readyz': API_URL } },
  // หน้าทดสอบข้อมูลในเครื่อง build แยกที่อยู่ จึงไม่ติดไปกับแอปจริง
  ...(mode === 'storage-test' && {
    build: { outDir: 'dist/storage-test', rolldownOptions: { input: 'storage-test.html' } },
  }),
}));
