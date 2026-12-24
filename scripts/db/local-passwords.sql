-- รหัสผ่านสมมติสำหรับ compose.yaml ในเครื่องตัวเองและชุดทดสอบเท่านั้น ห้ามใช้กับระบบจริง
ALTER ROLE pos_owner PASSWORD 'pos-local-only';
ALTER ROLE pos_app PASSWORD 'pos-local-only';
ALTER ROLE pos_auth PASSWORD 'pos-local-only';
ALTER ROLE pos_billing PASSWORD 'pos-local-only';
