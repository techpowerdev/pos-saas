import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountApp } from './account/index.ts';
import { startOfflineApp } from './platform/index.ts';

const root = document.getElementById('root');
if (!root) throw new Error('ไม่พบ #root');

createRoot(root).render(
  <StrictMode>
    <AccountApp />
  </StrictMode>,
);

// ตอนพัฒนาไม่มี sw.js และไม่ควรได้ไฟล์เก่าจากในเครื่อง
if (import.meta.env.PROD) void startOfflineApp();
