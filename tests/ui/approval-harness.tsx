import { createRoot } from 'react-dom/client';
import { useOwnerApproval } from '../../apps/web/src/account/index.ts';

/** หน้าที่ขออนุมัติ แทนหน้าส่วนลดและคืนเงินที่ยังไม่มี */
function Harness() {
  const { askOwner, approvalDialog } = useOwnerApproval();
  return (
    <main>
      <button
        type="button"
        style={{ minWidth: 48, minHeight: 48 }}
        onClick={async () => {
          const result = await askOwner({ title: 'ลดทั้งบิล 15%', amountSatang: 2400 });
          globalThis.approvalResults.push(result);
        }}
      >
        ขออนุมัติ
      </button>
      {approvalDialog}
    </main>
  );
}

globalThis.approvalResults = [];
document.body.innerHTML = '<div id="harness"></div>';
const root = document.getElementById('harness');
if (root) createRoot(root).render(<Harness />);
