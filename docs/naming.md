# แนวทางตั้งชื่อ

ใช้แบบเดียวกันตลอดในแต่ละส่วน ส่วนคำที่ใช้เรียกของแต่ละอย่างดูที่ [คำศัพท์กลาง](glossary.md)

| ส่วน | แบบ | ตัวอย่าง | ตรวจโดย |
|---|---|---|---|
| ตัวแปรและฟังก์ชัน | camelCase | `enrollDevice` | Biome |
| ชนิดข้อมูลและชิ้นส่วนหน้าจอ | PascalCase | `LockScreen` | Biome |
| ค่าคงที่แบบค่าเดี่ยว | UPPER_SNAKE_CASE | `REFRESH_MS` | Biome (กฎเสริม) |
| ค่าคงที่แบบรายการหรือตาราง | UPPER_SNAKE_CASE | `ROLE_NAMES` | รีวิว |
| ไฟล์ TypeScript | kebab-case | `device-store.ts` | Biome |
| ไฟล์อื่น และ URL | kebab-case | `sale.module.css`, `/v1/enrollment-codes` | รีวิว |
| ข้อมูลในเครื่องขาย (IndexedDB) | camelCase | `pinHash` | รีวิว |
| JSON ของ API | snake_case | `register_id` | ชุดทดสอบ |
| ตารางและคอลัมน์ | snake_case | `order_items` | รีวิว |
| รหัสข้อผิดพลาด | snake_case | `pin_wrong` | รีวิว |
| ตัวแปรแวดล้อม | UPPER_SNAKE_CASE | `AUTH_DATABASE_URL` | รีวิว |

## ค่าคงที่

ใช้ตัวใหญ่เมื่อครบทั้งสองข้อ คือประกาศไว้ระดับไฟล์ และค่าตายตัวตั้งแต่เขียนโค้ด การใช้ `const` อย่างเดียวไม่ทำให้เป็นค่าคงที่

```ts
const RETRY_MS = 10_000;
const HOUR = 60 * MINUTE;
const ROLE_NAMES = { owner: 'เจ้าของ', cashier: 'คนขาย' };

const billTotal = sumItems(items); // ได้ค่าระหว่างทำงาน
const formatBaht = (satang: number) => (satang / 100).toFixed(2); // ฟังก์ชัน
const staffSchema = z.object({ id }); // ได้จากการเรียกฟังก์ชัน
const problems: string[] = []; // เพิ่มค่าทีหลัง
```

- ใส่หน่วยในชื่อเมื่อค่ามีหน่วย เช่น `_MS`, `_SECONDS`, `_BYTES`
- ชุดทดสอบและหน้าทดลองใช้ camelCase กับข้อมูลตัวอย่างได้
- ชื่อที่ระบบอื่นกำหนด เช่น คอลัมน์ในผลจากฐานข้อมูล ใช้ตามระบบนั้น
