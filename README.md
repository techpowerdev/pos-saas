# pos-saas

ระบบขายหน้าร้านที่ใช้ได้แม้ไม่มีเน็ต

## ลองบนเครื่องตัวเอง

ต้องมี Docker

```sh
docker compose up --build
```

แล้วเปิด <http://localhost:3000> สมัครด้วยเบอร์มือถือสมมติ รหัส SMS อยู่ใน `docker compose logs app` หยุดด้วย Ctrl+C และลบข้อมูลที่ลองด้วย `docker compose down -v`

## พัฒนา

ต้องมี Node.js ตามรุ่นใน `.nvmrc`

```sh
npm ci
cp .env.example .env
docker compose up -d --wait db
npm run db:migrate
npm run dev:api   # หน้าต่างที่หนึ่ง รหัส SMS พิมพ์ที่นี่
npm run dev:web   # หน้าต่างที่สอง
```

| คำสั่ง | ใช้ทำอะไร |
|---|---|
| `npm run check` | ตรวจทุกอย่างที่ไม่ต้องใช้ Docker หรือเบราว์เซอร์ |
| `npm run test:ui` | ทดสอบหน้าจอ ข้อมูลในเครื่อง และการเปิดตอนไม่มีเน็ตใน Chromium (ครั้งแรกรัน `npx playwright install chromium` ก่อน) |
| `docker compose build && npm run test:image` | ทดสอบ image จริงกับ PostgreSQL รวมการกู้ข้อมูล |
| `npm run storage-test` | เปิดหน้าทดสอบข้อมูลในเครื่อง ใช้ข้อมูลสมมติ |
| `npm run format` | จัดรูปแบบโค้ด |
| `npm run docs` | สร้างสารบัญเอกสารใหม่ |

## โครงโค้ด

| ที่ | หน้าที่ |
|---|---|
| `apps/api/migrations` | โครงฐานข้อมูล ไฟล์ที่รวมแล้วห้ามแก้ ให้เพิ่มไฟล์ใหม่ |
| `packages/core` | สูตรและรูปแบบข้อมูลที่ใช้ร่วมกัน |
| `apps/api` | API และตัวส่งไฟล์หน้าเว็บ |
| `apps/web` | หน้าขายและหลังร้าน |
| `deploy/trial` | [ระบบทดลองบนโฮสต์](deploy/trial/README.md) |
| `docs` | [spec และ ADR](docs/README.md) |

หน้าจอประกอบจากชิ้นส่วนใน `apps/web/src/platform` และใช้สีจากตัวแปรใน `theme.css` ดูทุกแบบได้ที่ `/ui.html` ตอนรัน `npm run dev:web`

กติกาการทำงานอยู่ใน [CLAUDE.md](CLAUDE.md)
