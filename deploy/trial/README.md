# ระบบทดลอง

หน้าเว็บอยู่บน Cloudflare, API อยู่บน Render และฐานข้อมูลอยู่บน Neon เหตุผลอยู่ใน [spec T10](../../docs/specs/platform/T10-trial-hosting.md)

**ใช้ข้อมูลสมมติเท่านั้น** และห้ามส่งค่าลับในแชต issue หรือ PR ให้วางในช่องของแต่ละบริการโดยตรง

## ตั้งค่าครั้งแรก

ทำตามลำดับ เพราะขั้นหลังใช้ค่าจากขั้นก่อน

### 1. Neon

1. สร้างโปรเจกต์ PostgreSQL 18 ที่ Singapore แล้วจำกัดขนาดเครื่อง (compute) สูงสุดไว้ที่ 0.25 CU
2. เปิด SQL Editor วาง [`scripts/db/roles.sql`](../../scripts/db/roles.sql) ทั้งไฟล์แล้วรัน ห้ามสร้างบทบาทจากหน้า Roles
3. กด Connect ปิด Connection pooling แล้วคัดลอกเฉพาะ host ที่ขึ้นต้นด้วย `ep-`
4. วาง [`connection-values.sql`](connection-values.sql) แก้ host ในบรรทัดแรก แล้วรัน จะได้ตารางค่าสำหรับขั้นถัดไป เปิดหน้านี้ค้างไว้

### 2. Cloudflare

1. หน้า Workers & Pages จะแสดงชื่อย่อยของบัญชี ที่อยู่ของแอปคือ `https://pos-trial.<ชื่อย่อย>.workers.dev`
2. จด Account ID จากหน้าเดียวกัน
3. สร้าง API token จากแบบ Edit Cloudflare Workers และจำกัดเฉพาะบัญชีนี้

### 3. Render

1. กด New แล้วเลือก Blueprint เลือก repo นี้ กิ่ง `develop` และใส่ Blueprint Path เป็น `deploy/trial/render.yaml`
2. กรอกค่าที่ถาม

| ชื่อ | ค่า |
|---|---|
| `APP_ORIGIN` | ที่อยู่ของแอปจากขั้นที่ 2 ไม่มี `/` ท้าย |
| `DATABASE_URL`, `AUTH_DATABASE_URL`, `BILLING_DATABASE_URL`, `FRONT_PROXY_KEY` | จากตารางในขั้นที่ 1 |
| `TRIAL_PHONES` | เบอร์ผู้ทดลองทุกคนรวมทีมงาน คั่นด้วยจุลภาค |
| `OPERATOR_PHONES` | เบอร์ทีมงาน ต้องอยู่ใน `TRIAL_PHONES` ด้วย |

3. ในหน้า Settings ของ Blueprint ตั้ง Auto Sync เป็น No ไม่อย่างนั้นการแก้ `render.yaml` จะปล่อย API เองก่อน migration
4. จดที่อยู่ `https://….onrender.com` และคัดลอก Deploy Hook จาก Settings ของบริการ

### 4. GitHub

สร้าง Environment ชื่อ `trial` ใน Settings ของ repo จำกัดให้ใช้ได้เฉพาะกิ่ง `develop` แล้วใส่ค่าใน Environment นี้ ไม่ใช่ของทั้ง repo

| ชนิด | ชื่อ | ค่า |
|---|---|---|
| Secret | `MIGRATION_DATABASE_URL`, `FRONT_PROXY_KEY` | จากตารางในขั้นที่ 1 |
| Secret | `RENDER_DEPLOY_HOOK` | จากขั้นที่ 3 |
| Secret | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | จากขั้นที่ 2 |
| Variable | `API_URL` | ที่อยู่ `onrender.com` ไม่มี `/` ท้าย |
| Variable | `APP_URL` | ที่อยู่ของแอป ไม่มี `/` ท้าย |

### 5. เปิดรับสมัคร

1. ปล่อยรุ่นตามหัวข้อถัดไป
2. เปิดแอปแล้วเข้าใช้ด้วยเบอร์ทีมงาน ระบบจะพาไปหน้าทีมงาน แล้วประกาศข้อตกลงฉบับทดลอง ข้อความทั้งสามช่องให้บอกว่าเป็นระบบทดลอง ใช้ข้อมูลสมมติเท่านั้น และข้อมูลอาจถูกลบเมื่อไรก็ได้

## ปล่อยรุ่นใหม่

ใน GitHub เปิด Actions → deploy-trial → Run workflow แล้วเลือก `develop` ถ้าล้มที่ migration หรือ API หน้าเว็บจะยังเป็นรุ่นเดิม แก้แล้วกดใหม่ได้

## รหัสเข้าใช้

ผู้ทดลองกดขอรหัสในแอป แล้วทีมงานเปิด Logs ของบริการบน Render ค้นคำว่า `trial sms` ดูเบอร์ 4 ตัวท้าย แล้วบอกรหัสให้ผู้ทดลอง รหัสใช้ได้ 5 นาที

## เมื่อมีปัญหา

| อาการ | ทำอะไร |
|---|---|
| ขึ้นว่าต่อเซิร์ฟเวอร์ไม่ได้หลังไม่ได้ใช้นาน | API กำลังตื่น รอราว 1 นาทีแล้วลองใหม่ |
| `กรุณาเปิดแอปจากที่อยู่ของแอป` | เปิดผิดที่อยู่ หรือ `FRONT_PROXY_KEY` ใน GitHub กับ Render ไม่ตรงกัน |
| `คำขอนี้ไม่ได้มาจากแอป` | `APP_ORIGIN` บน Render ไม่ตรงกับที่อยู่ที่เปิด |
| `/readyz` ตอบ 503 | ค่าฐานข้อมูลผิดหรือโควตา Neon หมด ดู log ของ Render |
| `unrecognized configuration parameter "trial.host"` ใน SQL Editor | ยังไม่มีรหัสใดเปลี่ยน ให้รันไฟล์เดิมด้วย `psql` แทน |
