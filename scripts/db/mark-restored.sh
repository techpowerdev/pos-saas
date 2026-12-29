#!/bin/sh
# บันทึกว่าฐานข้อมูลนี้ถูกกู้มา: DATABASE_URL=... mark-restored.sh <เวลาที่ข้อมูลตรงถึง เช่น 2026-12-28 14:05:00+07>
# ต้องหยุด API ก่อนกู้ และรันไฟล์นี้ก่อนเปิด API อีกครั้ง ส่วน restore.sh เรียกให้เองแล้ว
# DATABASE_URL ต้องเป็นเจ้าของตารางหรือผู้ดูแลเซิร์ฟเวอร์
set -eu
: "${DATABASE_URL:?ต้องตั้ง DATABASE_URL}"
restored_to=${1:?ต้องระบุเวลาที่ข้อมูลตรงถึง}

psql "$DATABASE_URL" -Xqt -v ON_ERROR_STOP=1 -v restored_to="$restored_to" <<'SQL'
INSERT INTO ref.restores (restored_to) VALUES (:'restored_to')
RETURNING 'บันทึกการกู้แล้ว ข้อมูลตรงถึง ' || restored_to;
SQL
