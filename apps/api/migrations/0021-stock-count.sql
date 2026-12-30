-- ยอดคงเหลือ = จำนวนที่นับครั้งล่าสุด + รายการหลังเวลานับ บิลที่ขายก่อนนับจึงมาถึงเมื่อไรก็ได้ (ADR D6-01)
ALTER TABLE pos.stock_movements
  ADD COLUMN counted_milli bigint CHECK (counted_milli >= 0), -- จำนวนที่นับได้ null คือไม่ใช่การนับ หรือนับก่อนมีช่องนี้
  DROP CONSTRAINT stock_movements_delta_milli_check,
  ADD CONSTRAINT stock_movements_delta_milli_check CHECK (delta_milli <> 0 OR counted_milli IS NOT NULL);
ALTER TABLE pos.stock_balances
  ADD COLUMN counted_at timestamptz;                          -- เวลานับครั้งล่าสุด รายการที่ไม่ใหม่กว่านี้รวมในจำนวนที่นับแล้ว

-- การนับก่อนหน้านี้รวมในยอดแล้ว จึงจดแค่เวลา ยอดไม่เปลี่ยน
UPDATE pos.stock_balances b SET counted_at = c.at
FROM (SELECT shop_id, after->>'product_id' AS product_id, max(least(occurred_at, received_at)) AS at
      FROM pos.audit_logs WHERE action = 'stock.count' GROUP BY 1, 2) c
WHERE b.shop_id = c.shop_id AND b.product_id::text = c.product_id;

CREATE OR REPLACE FUNCTION pos.apply_stock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  -- เวลาที่ล้ำหน้าเวลาที่ได้รับมาจากนาฬิกาที่ผิด
  at timestamptz := least(NEW.occurred_at, NEW.received_at);
BEGIN
  -- คำสั่งนี้ล็อกแถวยอดด้วย การนับข้างล่างจึงเห็นทุกรายการที่บวกลบยอดไปก่อน
  INSERT INTO pos.stock_balances AS b (shop_id, branch_id, product_id, on_hand_milli)
  VALUES (NEW.shop_id, NEW.branch_id, NEW.product_id,
          CASE WHEN NEW.counted_milli IS NULL THEN NEW.delta_milli ELSE 0 END)
  ON CONFLICT (shop_id, branch_id, product_id)
  DO UPDATE SET updated_at = now(), on_hand_milli = b.on_hand_milli
    + CASE WHEN b.counted_at >= at THEN 0 ELSE EXCLUDED.on_hand_milli END;
  IF NEW.counted_milli IS NOT NULL THEN
    UPDATE pos.stock_balances b
    SET counted_at = at, on_hand_milli = NEW.counted_milli + coalesce((
      SELECT sum(m.delta_milli) FROM pos.stock_movements m
      WHERE m.shop_id = NEW.shop_id AND m.product_id = NEW.product_id AND m.branch_id = NEW.branch_id
        AND m.occurred_at > at AND m.received_at > at AND m.counted_milli IS NULL), 0)
    WHERE b.shop_id = NEW.shop_id AND b.branch_id = NEW.branch_id AND b.product_id = NEW.product_id
      AND (b.counted_at IS NULL OR b.counted_at <= at);
  END IF;
  RETURN NULL;
END $$;
