-- ชื่อร้านบนเอกสารที่ลูกค้าได้รับ แก้ชื่อร้านแล้วใบเก่าจึงไม่เปลี่ยน (ADR C7-01)
ALTER TABLE pos.documents ADD COLUMN shop_name text;
-- ก่อนไฟล์นี้ยังแก้ชื่อร้านไม่ได้ ชื่อปัจจุบันจึงเป็นชื่อตอนออกทุกใบ
UPDATE pos.documents d SET shop_name = s.name FROM pos.shops s WHERE s.id = d.shop_id;
ALTER TABLE pos.documents ALTER COLUMN shop_name SET NOT NULL;

-- แอปรุ่นก่อนไม่ส่งชื่อมา และ API รุ่นก่อนไม่รู้จักช่องนี้ ต้องบันทึกบิลต่อได้
CREATE FUNCTION pos.fill_document_shop_name() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  SELECT name INTO NEW.shop_name FROM pos.shops WHERE id = NEW.shop_id;
  RETURN NEW;
END $$;
CREATE TRIGGER fill_shop_name BEFORE INSERT ON pos.documents
  FOR EACH ROW WHEN (NEW.shop_name IS NULL) EXECUTE FUNCTION pos.fill_document_shop_name();
