import { Button } from '../platform/index.ts';
import { LegalLinks } from './legal-document.tsx';
import { useLegal } from './use-legal.ts';

/** ให้อ่านนโยบายได้ก่อนส่งเบอร์ ถ้ายังไม่ประกาศจะไม่มีลิงก์ */
export function PrivacyLink() {
  const { legal, busy, error, load } = useLegal();
  if (legal?.current) return <LegalLinks edition={legal.current} only="privacy" />;
  if (!error) return null;
  return (
    <Button variant="plain" disabled={busy} onClick={load}>
      โหลดนโยบายความเป็นส่วนตัวอีกครั้ง
    </Button>
  );
}
