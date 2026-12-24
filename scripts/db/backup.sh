#!/bin/sh
# สำรองฐานข้อมูล: DATABASE_URL=... backup.sh <ไฟล์ปลายทาง>
# ใช้ pg_dump มาตรฐาน จึงรันได้กับทุกโฮสต์ รุ่นของ pg_dump ต้องไม่เก่ากว่าเซิร์ฟเวอร์
set -eu
: "${DATABASE_URL:?ต้องตั้ง DATABASE_URL}"
output=${1:?ต้องระบุไฟล์ปลายทาง}

umask 077
trap 'rm -f "$output.partial"' EXIT
pg_dump --format=custom --file="$output.partial" --dbname="$DATABASE_URL"
# เปลี่ยนชื่อเมื่อเสร็จเท่านั้น ไฟล์ที่เขียนค้างจึงไม่ถูกเข้าใจว่าเป็นสำเนาที่ใช้ได้
mv "$output.partial" "$output"
