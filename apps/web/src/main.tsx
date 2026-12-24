import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SystemStatus, startOfflineApp } from './platform/index.ts';

const root = document.getElementById('root');
if (!root) throw new Error('ไม่พบ #root');

createRoot(root).render(
  <StrictMode>
    <SystemStatus />
  </StrictMode>,
);

// ตอนพัฒนาไม่มี sw.js และไม่ควรได้ไฟล์เก่าจากในเครื่อง
if (import.meta.env.PROD) void startOfflineApp();
