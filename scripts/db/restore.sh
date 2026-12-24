#!/bin/sh
# กู้ฐานข้อมูลลงฐานใหม่ที่ว่าง: DATABASE_URL=... restore.sh <ไฟล์สำรอง>
# บทบาทที่ตารางอ้างถึงต้องสร้างไว้ก่อน เพราะ pg_dump ไม่เก็บบทบาท
set -eu
: "${DATABASE_URL:?ต้องตั้ง DATABASE_URL}"
input=${1:?ต้องระบุไฟล์สำรอง}

existing=$(psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c "
  SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'")
if [ "$existing" != 0 ]; then
  echo 'ฐานข้อมูลปลายทางไม่ว่าง จึงไม่กู้ทับ' >&2
  exit 1
fi

pg_restore --exit-on-error --single-transaction --no-owner --dbname="$DATABASE_URL" "$input"
