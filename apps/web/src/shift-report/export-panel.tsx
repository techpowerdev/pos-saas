import type { ReportRange } from '@pos/core';
import { Button, Notice } from '../platform/index.ts';
import type { ExportState } from './use-export.ts';

type ExportPanelProps = {
  state: ExportState;
  range: ReportRange;
  onStart: (range: ReportRange) => void;
  onShare: (file: File) => void;
};

export function ExportPanel({ state, range, onStart, onShare }: ExportPanelProps) {
  return (
    <>
      <div role="status">
        {state.name === 'working' && (
          <Notice icon="cloud">
            <strong>กำลังทำไฟล์</strong>
            <p>อย่าเพิ่งปิดหน้านี้</p>
          </Notice>
        )}
        {(state.name === 'ready' || state.name === 'saved') && (
          <Notice icon="ok">
            <strong>{state.name === 'ready' ? 'ไฟล์พร้อมแล้ว' : 'ดาวน์โหลดไฟล์แล้ว'}</strong>
            <p>{state.name === 'ready' ? state.file.name : state.fileName}</p>
          </Notice>
        )}
      </div>
      {state.name === 'failed' && (
        <Notice tone="error">
          {state.isOffline ? (
            <>
              <strong>ยังไม่ได้ไฟล์ เพราะต่อเซิร์ฟเวอร์ไม่ได้</strong>
              <p>ตรวจอินเทอร์เน็ตแล้วกดส่งออกใหม่ ถ้าช่วงยาวมาก ลองเลือกช่วงให้สั้นลง</p>
            </>
          ) : (
            state.message
          )}
        </Notice>
      )}
      {state.name === 'ready' ? (
        <Button variant="next" onClick={() => onShare(state.file)}>
          บันทึกไฟล์
        </Button>
      ) : (
        state.name !== 'working' && <Button onClick={() => onStart(range)}>ส่งออก Excel</Button>
      )}
    </>
  );
}
