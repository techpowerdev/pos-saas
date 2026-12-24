<!-- สร้างด้วย npm run docs ห้ามแก้มือ -->
# เอกสารของโปรเจกต์

spec บอกว่างานหนึ่งทำอะไรและผ่านเมื่อไร ส่วน ADR บอกว่าตัดสินใจอะไรและเพราะอะไร

## ฐานระบบ (platform)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [T4 วางโครงโปรเจกต์](specs/platform/T4-project-setup.md) | รอตรวจ |
| ADR | [เริ่มด้วย PWA](adr/platform/T4-01-pwa-first.md) | ยอมรับ |
| ADR | [เทคโนโลยีหลัก](adr/platform/T4-02-core-stack.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [image เดียวและแบ่งโค้ดตามกลุ่ม](adr/platform/T4-03-single-image.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |

## ข้อมูลในเครื่องและการส่งบิล (sync)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| ADR | [บันทึกในเครื่องแบบ strict](adr/sync/T4-04-strict-durability.md) | ยอมรับ |

## ใบเสร็จและภาษี (receipt-tax)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [C2 สูตรเงินและ VAT](specs/receipt-tax/C2-money-vat.md) | รออนุมัติ |
| ADR | [ปัดเศษและถอด VAT ที่ระดับบิล](adr/receipt-tax/C2-01-bill-level-vat.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [รูปแบบเลขเอกสาร](adr/receipt-tax/T4-05-document-number.md) | ยอมรับ (ยังต้องยืนยันเรื่องเริ่มชุดเลขใหม่กับสรรพากร) |
