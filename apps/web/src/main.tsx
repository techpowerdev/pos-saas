import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SystemStatus } from './platform/index.ts';

const root = document.getElementById('root');
if (!root) throw new Error('ไม่พบ #root');

createRoot(root).render(
  <StrictMode>
    <SystemStatus />
  </StrictMode>,
);
