#!/bin/sh
# กู้ฐานข้อมูลลงฐานใหม่ที่ว่าง: DATABASE_URL=... restore.sh <ไฟล์สำรอง> <ครั้งที่กู้>
# ครั้งที่กู้นับรวมทุกครั้งของระบบนี้ ดูวิธีนับใน mark-restored.sh
# บทบาทที่ตารางอ้างถึงต้องสร้างไว้ก่อน เพราะ pg_dump ไม่เก็บบทบาท
set -eu
: "${DATABASE_URL:?ต้องตั้ง DATABASE_URL}"
input=${1:?ต้องระบุไฟล์สำรอง}
restore_no=${2:?ต้องระบุครั้งที่กู้ นับรวมทุกครั้งของระบบนี้ ครั้งแรกคือ 1}
case $restore_no in
  '' | *[!0-9]* | 0*)
    echo 'ครั้งที่กู้ต้องเป็นจำนวนเต็มตั้งแต่ 1' >&2
    exit 1
    ;;
esac

existing=$(psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c "
  SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'")
if [ "$existing" != 0 ]; then
  echo 'ฐานข้อมูลปลายทางไม่ว่าง จึงไม่กู้ทับ' >&2
  exit 1
fi

pg_restore --exit-on-error --single-transaction --no-owner --dbname="$DATABASE_URL" "$input"

# เครื่องขายต้องรู้ว่าข้อมูลย้อน จึงบันทึกก่อนเปิด API (ADR A11-01)
if [ "$(psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('ref.restores') IS NOT NULL")" = t ]; then
  # เวลาที่เริ่มสำรอง ข้อมูลในไฟล์จึงไม่เก่ากว่านี้
  backed_up_at=$(TZ=UTC pg_restore --list "$input" | sed -n 's/^; *Archive created at //p')
  "$(dirname "$0")/mark-restored.sh" "$restore_no" "$backed_up_at"
else
  echo 'กู้แล้ว แต่ไฟล์นี้สำรองก่อนมีตาราง ref.restores ให้รัน migration แล้วรัน mark-restored.sh ก่อนเปิด API' >&2
fi
