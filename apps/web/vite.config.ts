import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { serviceWorker } from './service-worker-plugin.ts';

const API_URL = 'http://localhost:3000';

export default defineConfig(({ mode }) => ({
  plugins: [react(), serviceWorker()],
  server: { proxy: { '/v1': API_URL, '/readyz': API_URL } },
  // โหลดเมื่อกดส่งออก ถ้าไม่บอกไว้ Vite จะเพิ่งพบตอนนั้นแล้วโหลดหน้าใหม่ระหว่างพัฒนา
  optimizeDeps: { include: ['fflate'] },
  // หน้าทดสอบข้อมูลในเครื่อง build แยกที่อยู่ จึงไม่ติดไปกับแอปจริง
  ...(mode === 'storage-test' && {
    build: { outDir: 'dist/storage-test', rolldownOptions: { input: 'storage-test.html' } },
  }),
}));
