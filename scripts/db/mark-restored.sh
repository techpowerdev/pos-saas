#!/bin/sh
# บันทึกว่าฐานข้อมูลนี้ถูกกู้มา: DATABASE_URL=... mark-restored.sh <ครั้งที่กู้> <เวลาที่ข้อมูลตรงถึง เช่น 2026-12-28 14:05:00+07>
# ครั้งที่กู้นับรวมทุกครั้งของระบบนี้ ครั้งแรกคือ 1 ต้องจดไว้นอกฐานข้อมูล เพราะบันทึกในฐานถูกกู้ย้อนไปด้วย
# ใช้เลขเดิมซ้ำ เลขใบเสร็จของเครื่องที่จับคู่หลังกู้ซ้ำได้ ถ้าไม่แน่ใจให้ใส่เลขที่มากกว่า (ADR A11-02)
# ต้องหยุด API ก่อนกู้ และรันไฟล์นี้ก่อนเปิด API อีกครั้ง ส่วน restore.sh เรียกให้เองแล้ว
# DATABASE_URL ต้องเป็นเจ้าของตารางหรือผู้ดูแลเซิร์ฟเวอร์
set -eu
: "${DATABASE_URL:?ต้องตั้ง DATABASE_URL}"
restore_no=${1:?ต้องระบุครั้งที่กู้ นับรวมทุกครั้งของระบบนี้}
restored_to=${2:?ต้องระบุเวลาที่ข้อมูลตรงถึง}

saved=$(psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -v restore_no="$restore_no" -v restored_to="$restored_to" <<'SQL'
INSERT INTO ref.restores (restore_no, restored_to)
SELECT :'restore_no'::integer, :'restored_to'::timestamptz
WHERE :'restore_no'::integer > (SELECT coalesce(max(restore_no), 0) FROM ref.restores)
RETURNING 'บันทึกการกู้ครั้งที่ ' || restore_no || ' แล้ว ข้อมูลตรงถึง ' || restored_to;
SQL
)
if [ -z "$saved" ]; then
  echo "ยังไม่ได้บันทึกการกู้ เพราะฐานนี้เคยกู้ครั้งที่ $restore_no หรือมากกว่าแล้ว ให้รัน mark-restored.sh ด้วยเลขที่ถูกก่อนเปิด API" >&2
  exit 1
fi
echo "$saved"
