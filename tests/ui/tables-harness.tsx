import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useOwnerConnection } from '../../apps/web/src/account/owner-connection.ts';
import { TablesCard, TablesPage } from '../../apps/web/src/restaurant/index.ts';

/** แท็บ "ร้าน" ที่มีเฉพาะการ์ดโต๊ะ ใช้จนกว่าหน้าขายจะรองรับโต๊ะและการ์ดนี้ขึ้นในแอปจริง */
function Harness() {
  const connection = useOwnerConnection(() => {});
  const [isManaging, setIsManaging] = useState(false);
  return (
    <main style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
      {isManaging ? (
        <TablesPage connection={connection} onBack={() => setIsManaging(false)} />
      ) : (
        <TablesCard connection={connection} onOpen={() => setIsManaging(true)} />
      )}
    </main>
  );
}

document.body.innerHTML = '<div id="harness"></div>';
const root = document.getElementById('harness');
if (root) createRoot(root).render(<Harness />);
