<!-- สร้างด้วย npm run docs ห้ามแก้มือ -->
# เอกสารของโปรเจกต์

spec บอกว่างานหนึ่งทำอะไรและผ่านเมื่อไร ส่วน ADR บอกว่าตัดสินใจอะไรและเพราะอะไร

## ฐานระบบ (platform)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [A2 ฐานข้อมูลที่แยกแต่ละร้าน](specs/platform/A2-tenant-database.md) | รอตรวจ |
| spec | [T10 ระบบทดลองบนโฮสต์](specs/platform/T10-trial-hosting.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (30 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ และรอลองบนโฮสต์จริง |
| spec | [T4 วางโครงโปรเจกต์](specs/platform/T4-project-setup.md) | รอตรวจ |
| spec | [T5 ชิ้นส่วนหน้าจอกลาง](specs/platform/T5-ui-kit.md) | รอตรวจ |
| spec | [T6 แนวทางตั้งชื่อ](specs/platform/T6-naming.md) | รอตรวจ |
| spec | [T7 จำกัดเวลาของคำสั่งฐานข้อมูล](specs/platform/T7-query-time-limit.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [T8 แบ่งการเชื่อมต่อฐานข้อมูลให้ทุกร้าน](specs/platform/T8-shop-share.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [T9 รันชุดทดสอบหน้าจอพร้อมกันหลายเครื่อง](specs/platform/T9-parallel-ui-tests.md) | โค้ดเสร็จแล้ว รอตรวจ |
| ADR | [ชื่อช่องใน JSON เป็น snake_case](adr/platform/A1-03-json-names.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [กั้นข้อมูลร้านในฐานข้อมูล](adr/platform/A2-01-tenant-isolation.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [แก้โครงฐานข้อมูลด้วยไฟล์ SQL](adr/platform/A2-02-sql-migrations.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [Cloudflare อยู่หน้า API](adr/platform/T10-01-edge-front.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [เริ่มด้วย PWA](adr/platform/T4-01-pwa-first.md) | ยอมรับ |
| ADR | [เทคโนโลยีหลัก](adr/platform/T4-02-core-stack.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [image เดียวและแบ่งโค้ดตามกลุ่ม](adr/platform/T4-03-single-image.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [CSS ธรรมดาและฟอนต์ในแอป](adr/platform/T5-01-plain-css.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |

## บัญชีร้านและสิทธิ์ (account)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [A1 สมัคร เข้าใช้ สิทธิ์ และจับคู่เครื่อง](specs/account/A1-signup-and-access.md) | ตรวจแล้ว รอรวม |
| spec | [A6 เจ้าของเปลี่ยนเบอร์โทร](specs/account/A6-change-phone.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [A7 กู้ร้านเมื่อเบอร์เจ้าของหายถาวร](specs/account/A7-owner-recovery.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) |
| spec | [A9 หน้าจอกับสิทธิ์ต้องเป็นร้านเดียวกัน](specs/account/A9-shop-on-screen.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (28 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [D4 สิทธิ์และประวัติ](specs/account/D4-permissions-and-audit.md) | รอตรวจ (อนุมัติแผนแล้ว 24 ธ.ค. 2026) |
| spec | [E2 ตั้งค่าร้านเอง เมนูตัวอย่าง และบิลทดสอบ](specs/account/E2-shop-setup.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) ส่วนที่ 1 รวมแล้ว ส่วนที่ 2 (บิลทดสอบ) เสร็จแล้ว รอตรวจ |
| spec | [F4 ค่าสมาชิกของร้าน](specs/account/F4-membership.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) ส่วนที่ 1 และ 2 รวมแล้ว ส่วนที่ 3 รอตรวจ |
| spec | [F5 บันทึกการยอมรับข้อตกลงตอนสมัคร](specs/account/F5-legal-acceptance.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว |
| ADR | [ตัวตนสามแบบ และ PIN ไม่ใช่รหัสผ่านของเซิร์ฟเวอร์](adr/account/A1-01-three-identities.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [เจ้าของเข้าใช้ด้วยรหัส SMS](adr/account/A1-02-sms-otp.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [เปลี่ยนเบอร์ทันทีและให้เบอร์เดิมเอาคืนได้](adr/account/A6-01-phone-change-with-restore.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [กู้ร้านด้วยเครื่อง บัตร และเวลารอ](adr/account/A7-01-owner-recovery-evidence.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [อนุมัติด้วย PIN เจ้าของในเครื่อง](adr/account/D4-01-local-approval.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [เซิร์ฟเวอร์เป็นคนเขียนประวัติ](adr/account/D4-02-audit-source.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ทีมงานยืนยันการจ่ายผ่านหน้าเว็บ](adr/account/F4-01-operator-confirmation.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [เก็บข้อความของข้อตกลงในฐานข้อมูล](adr/account/F5-01-legal-text-in-database.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [เข้าใช้ในช่วงทดลอง](adr/account/T10-02-trial-sign-in.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |

## ข้อมูลในเครื่องและการส่งบิล (sync)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [A10 เพดานขนาดข้อมูลที่เครื่องหนึ่งส่งได้](specs/sync/A10-send-limit.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (28 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [A11 ส่งบิลซ้ำหลังกู้ฐานข้อมูล](specs/sync/A11-resend-after-restore.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (30 ธ.ค. 2026) ส่วนที่ 1 รวมแล้ว |
| spec | [A3 ฐานข้อมูลในเครื่อง](specs/sync/A3-local-database.md) | รอตรวจ |
| spec | [A4 ส่งบิลและกันบิลซ้ำ](specs/sync/A4-send-bills.md) | อนุมัติแผนแล้ว PR 1 และ 2 รวมแล้ว PR 3 รอตรวจ |
| spec | [A5 เลขบิลและสถานะรอส่ง](specs/sync/A5-bill-numbers.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว 24 ธ.ค. 2026 |
| spec | [A8 ใช้เวลาจริงกับบิลแม้นาฬิกาเครื่องผิด](specs/sync/A8-real-time-on-bills.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (28 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [E3 เปลี่ยนเครื่องขายและแจ้งบิลที่ต้องตรวจ](specs/sync/E3-change-device.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) |
| ADR | [รู้ว่างานหายจากงานล่าสุดที่ตอบรับ](adr/sync/A11-01-detect-lost-operations.md) | ใช้อยู่ |
| ADR | [สร้างสิ่งที่หายคืนจากข้อมูลในเครื่อง](adr/sync/A11-02-rebuild-from-device.md) | ใช้อยู่ |
| ADR | [แยกฐานข้อมูลตามเครื่องและเก็บงานเป็นลำดับ](adr/sync/A3-01-local-data-layout.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [service worker ที่เขียนเอง](adr/sync/A3-02-offline-app-shell.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [รับทีละงาน และกักแทนการปฏิเสธ](adr/sync/A4-01-receive-operations.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [บิลค้างจากเครื่องที่ถูกถอด](adr/sync/A4-02-revoked-device.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ใบคืนเงินและลำดับ](adr/sync/A4-03-refund-order.md) | ใช้อยู่ ยกเว้นข้อที่ต้องได้คำตอบ `applied` ก่อนจ่ายและข้อที่กักใบถัดไปตามใบก่อนหน้า ซึ่ง [ADR D3-01](../shift-report/D3-01-refund-vat-on-server.md) แทนแล้ว |
| ADR | [ออกเลขเอกสารในเครื่อง](adr/sync/A5-01-local-document-number.md) | ข้อเสนอ (มีผลเมื่อรวม PR เลขบิล #18) |
| ADR | [ขายได้ทีละแท็บ](adr/sync/A5-02-single-sale-tab.md) | ข้อเสนอ (มีผลเมื่อรวม PR เลขบิล #18) |
| ADR | [เวลาขายจริงมาจากเซิร์ฟเวอร์](adr/sync/A8-01-real-time-from-server.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ฐานข้อมูลลองขายแยกจากของจริง](adr/sync/E2-01-practice-database.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ส่งบิลค้างแทนเครื่องเดิม](adr/sync/E3-01-send-for-previous-device.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [บันทึกในเครื่องแบบ strict](adr/sync/T4-04-strict-durability.md) | ยอมรับ |

## สินค้าและสต๊อก (catalog)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [B1 สินค้าและหมวด](specs/catalog/B1-products-and-categories.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (24 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [D1 สต๊อก](specs/catalog/D1-stock.md) | อนุมัติแผนแล้ว (25 ธ.ค. 2026) เลือกแบบ ก ส่วนที่ 1 รวมแล้ว ส่วนที่ 2 โค้ดเสร็จแล้ว รอตรวจ |
| spec | [D6 ยอดสต๊อกไม่ขึ้นกับลำดับที่บิลมาถึง](specs/catalog/D6-late-bills-after-count.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (30 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [D7 นับสต๊อกตอนโต๊ะยังไม่จ่ายแล้วไม่ถูกหักซ้ำ](specs/catalog/D7-table-stock-time.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (31 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [E2 นำเข้าสินค้าจาก Excel](specs/catalog/E2-import-products.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| ADR | [ยอดคงเหลือในเครื่อง](adr/catalog/D1-01-stock-on-device.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [คิดส่วนต่างของการนับที่เซิร์ฟเวอร์](adr/catalog/D1-02-count-on-server.md) | ถูกแทนโดย [ADR D6-01](D6-01-balance-from-count.md) ยกเว้นเรื่องเวลาที่ใช้เทียบและการนับที่เก่ากว่า ซึ่งยังใช้อยู่ |
| ADR | [คิดยอดคงเหลือจากจำนวนที่นับครั้งล่าสุด](adr/catalog/D6-01-balance-from-count.md) | ใช้อยู่ |
| ADR | [ตัดสต๊อกของโต๊ะด้วยเวลาที่สั่ง](adr/catalog/D7-01-cut-at-order-time.md) | ใช้อยู่ |

## ขายและรับเงิน (selling)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [B2 หน้าขายและตะกร้า](specs/selling/B2-sale-screen.md) | รอตรวจ |
| spec | [B3 ตัวเลือกเมนูและเลขคิว](specs/selling/B3-options-and-queue.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (24 ธ.ค. 2026) ส่วนหลังร้านรวมแล้ว ส่วนหน้าขายรอตรวจ |
| spec | [B4 ส่วนลด](specs/selling/B4-discounts.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [B5 หน้ารับเงินและปิดบิล](specs/selling/B5-payment.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) |
| spec | [B6 QR พร้อมเพย์](specs/selling/B6-promptpay-qr.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) |
| spec | [B7 พักบิล](specs/selling/B7-held-bills.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| ADR | [เลขคิวออกในเครื่อง](adr/selling/B3-01-queue-number.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |

## ใบเสร็จและภาษี (receipt-tax)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [C1 ใบเสร็จรับเงิน](specs/receipt-tax/C1-receipt.md) | เจ้าของโปรเจกต์อนุมัติแผนส่วนที่ 1 (หน้าตาใบเสร็จ) แล้ว (25 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ ส่วนที่ 2 (เครื่องพิมพ์) รอผลทดสอบเครื่องพิมพ์ T1 |
| spec | [C2 สูตรเงินและ VAT](specs/receipt-tax/C2-money-vat.md) | รอตรวจ |
| spec | [C6 เลขผู้เสียภาษีของร้านที่ไม่จด VAT](specs/receipt-tax/C6-seller-tax-id.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [C7 แก้ชื่อร้าน](specs/receipt-tax/C7-shop-name.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [C8 เปลี่ยนสถานะ VAT ของร้าน](specs/receipt-tax/C8-vat-status.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| spec | [C9 แก้ข้อมูลผู้เสียภาษีของร้านที่จด VAT](specs/receipt-tax/C9-vat-seller-details.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) โค้ดเสร็จแล้ว รอตรวจ |
| ADR | [ข้อมูลร้านบนใบเสร็จเก่า](adr/receipt-tax/C1-01-receipt-header-source.md) | ใช้อยู่ ยกเว้นข้อที่ให้ชื่อร้านใช้ค่าปัจจุบัน ซึ่ง ADR C7-01 แทน |
| ADR | [ปัดเศษและถอด VAT ที่ระดับบิล](adr/receipt-tax/C2-01-bill-level-vat.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ชื่อร้านบนเอกสาร](adr/receipt-tax/C7-01-document-shop-name.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [วันเริ่มใช้สถานะ VAT](adr/receipt-tax/C8-01-vat-start-date.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [รูปแบบเลขเอกสาร](adr/receipt-tax/T4-05-document-number.md) | ยอมรับ (ยังต้องยืนยันเรื่องเริ่มชุดเลขใหม่กับสรรพากร) |

## กะและรายงาน (shift-report)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [D2 ปิดกะและนับเงิน](specs/shift-report/D2-close-shift.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) |
| spec | [D3 คืนเงินและยกเลิกบิล](specs/shift-report/D3-refunds.md) | อนุมัติแผนแล้ว (25 ธ.ค. 2026) ส่วนที่ 1 และ 2 รวมแล้ว ส่วนที่ 3 เขียนใน PR นี้ |
| spec | [D5 เงินเข้า-ออกลิ้นชัก](specs/shift-report/D5-cash-movements.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) |
| spec | [E1 รายงานยอดขายรายวัน](specs/shift-report/E1-daily-sales-report.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) |
| spec | [E1 รายงานกะ และส่งออก Excel](specs/shift-report/E1-shift-report-and-excel.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (25 ธ.ค. 2026) |
| ADR | [กะเป็นของเครื่อง](adr/shift-report/B5-01-shift-per-device.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [คิดยอดที่ควรมีในเครื่อง](adr/shift-report/D2-01-expected-cash-on-device.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [เซิร์ฟเวอร์คิด VAT ของใบคืน](adr/shift-report/D3-01-refund-vat-on-server.md) | ใช้อยู่ |

## ร้านอาหาร (restaurant)

| ชนิด | เรื่อง | สถานะ |
|---|---|---|
| spec | [R1 โต๊ะและบิลเปิดค้าง](specs/restaurant/R1-tables.md) | อนุมัติแผนแล้ว 26 ธ.ค. 2026 ส่วนที่ 1 (ตั้งค่า) รวมแล้วใน PR 59 ส่วนที่ 2 (หน้าขาย) อยู่ใน PR นี้ |
| spec | [R3 หลายเครื่องใช้โต๊ะร่วมกัน](specs/restaurant/R3-shared-tables.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (26 ธ.ค. 2026) |
| spec | [R4 ย้ายโต๊ะ รวมโต๊ะ และแยกบิล](specs/restaurant/R4-move-merge-split.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (27 ธ.ค. 2026) |
| spec | [R5 ค่าบริการ](specs/restaurant/R5-service-charge.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (27 ธ.ค. 2026) |
| spec | [R6 หน้ารับออเดอร์บนมือถือ](specs/restaurant/R6-one-hand-order.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (27 ธ.ค. 2026) |
| spec | [R7 บอกเจ้าของเมื่อโต๊ะถูกคิดเงินเกินที่สั่ง](specs/restaurant/R7-overcharge-history.md) | เจ้าของโปรเจกต์อนุมัติแผนแล้ว (28 ธ.ค. 2026) |
| ADR | [ข้อมูลบิลของโต๊ะ](adr/restaurant/R1-01-ticket-data.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [รวมโต๊ะจากหลายเครื่อง](adr/restaurant/R3-01-merge-shared-tables.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ถามเซิร์ฟเวอร์เป็นรอบ](adr/restaurant/R3-02-poll-for-tables.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ย้ายและรวมโต๊ะด้วยงานเดียว](adr/restaurant/R4-01-move-ticket.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [แยกบิลโดยคิดเงินทีละส่วน](adr/restaurant/R4-02-split-by-settlement.md) | ข้อเสนอ (มีผลเมื่อรวม PR นี้) |
| ADR | [ค่าบริการเฉพาะบิลของโต๊ะ](adr/restaurant/R5-01-service-charge.md) | เจ้าของโปรเจกต์อนุมัติแล้ว (27 ธ.ค. 2026) |
| ADR | [ชิ้นที่เหมือนกันแทนกันได้ตอนคิดเงิน](adr/restaurant/R5-02-interchangeable-items.md) | เจ้าของโปรเจกต์อนุมัติแล้ว (27 ธ.ค. 2026) |
