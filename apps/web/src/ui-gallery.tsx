import { type ReactNode, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AppShell,
  Button,
  Card,
  ChoiceButton,
  ChoiceGroup,
  Dialog,
  IconButton,
  Keypad,
  type NavItem,
  Notice,
  QuantityStepper,
  Snackbar,
  SyncStatus,
  TextField,
} from './platform/index.ts';
import styles from './ui-gallery.module.css';

/** หน้ารวมชิ้นส่วนสำหรับดูและทดสอบ มีเฉพาะตอนพัฒนา ข้อมูลทั้งหมดเป็นตัวอย่างสมมติ */

const navItems = [
  { id: 'sale', label: 'ขาย', icon: 'sale' },
  { id: 'bills', label: 'บิล', icon: 'bill' },
  { id: 'products', label: 'สินค้า', icon: 'product', tabletOnly: true },
  { id: 'shift', label: 'ปิดกะ', icon: 'shift' },
  { id: 'report', label: 'รายงาน', icon: 'report' },
  { id: 'settings', label: 'ตั้งค่า', icon: 'settings', tabletOnly: true },
] as const satisfies readonly NavItem<string>[];

const textSizes = [
  { value: 'normal', label: 'ปกติ' },
  { value: 'large', label: 'ใหญ่' },
] as const;

const dineOptions = [
  { value: 'here', label: 'กินที่ร้าน' },
  { value: 'takeaway', label: 'กลับบ้าน' },
] as const;

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <div className={styles.stack}>
        <h2>{title}</h2>
        {children}
      </div>
    </Card>
  );
}

function Gallery() {
  const [page, setPage] = useState<(typeof navItems)[number]['id']>('sale');
  const [textSize, setTextSize] = useState<'normal' | 'large'>('normal');
  const [dine, setDine] = useState<'here' | 'takeaway'>('here');
  const [pearl, setPearl] = useState(false);
  const [quantity, setQuantity] = useState(2);
  const [digits, setDigits] = useState('');
  const [price, setPrice] = useState('สิบบาท');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [saved, setSaved] = useState(0);

  const priceError = /^\d+$/.test(price) ? undefined : 'ใส่เป็นตัวเลข เช่น 10';

  return (
    <AppShell items={navItems} current={page} onNavigate={setPage}>
      <div className={styles.page}>
        <header className={styles.head}>
          <h1>ชิ้นส่วนหน้าจอ</h1>
          <ChoiceGroup
            label="ขนาดตัวหนังสือ"
            options={textSizes}
            value={textSize}
            onChange={(size) => {
              setTextSize(size);
              document.documentElement.dataset.textSize = size;
            }}
          />
        </header>
        <div className={styles.grid}>
          <Part title="ปุ่ม">
            <Button variant="next" onClick={() => setDialogOpen(true)}>
              รับเงิน 270.00
            </Button>
            <Button>พักบิล</Button>
            <Button variant="danger">คืนเงิน</Button>
            <Button variant="next" disabled>
              ยังกดไม่ได้
            </Button>
            <div className={styles.row}>
              <Button size="small">ปุ่มเล็ก</Button>
              <IconButton icon="scan" label="สแกนบาร์โค้ด" />
              <IconButton icon="print" label="พิมพ์ซ้ำ" size="small" />
              <IconButton icon="bin" label="ลบ เค้กส้ม" tone="bad" onClick={() => setDeleted(true)} />
            </div>
            <Snackbar message={deleted ? 'ลบ เค้กส้ม แล้ว' : null} onUndo={() => setDeleted(false)} />
          </Part>
          <Part title="ช่องกรอก">
            <TextField label="ค้นหาสินค้า" hideLabel icon="search" placeholder="ค้นหาสินค้า" />
            <TextField label="ชื่อสินค้า" defaultValue="ชาไทยเย็น" hint="ชื่อนี้ขึ้นบนใบเสร็จ" />
            <form
              className={styles.stack}
              onSubmit={(event) => {
                event.preventDefault();
                setSaved((count) => count + 1);
              }}
            >
              <TextField
                label="ราคาขาย"
                inputMode="numeric"
                value={price}
                error={priceError}
                onChange={(event) => setPrice(event.target.value)}
              />
              <Button type="submit" disabled={priceError !== undefined}>
                บันทึก
              </Button>
              <p data-testid="saved">บันทึกแล้ว {saved} ครั้ง</p>
            </form>
          </Part>
          <Part title="ตัวเลือก">
            <ChoiceGroup label="วิธีรับสินค้า" options={dineOptions} value={dine} onChange={setDine} />
            <div className={styles.row}>
              <ChoiceButton selected={pearl} onClick={() => setPearl(!pearl)}>
                ไข่มุก +10
              </ChoiceButton>
            </div>
            <QuantityStepper name="ชาไทยเย็น" value={quantity} max={3} onChange={setQuantity} />
            <QuantityStepper
              name="คุกกี้"
              value={quantity}
              max={3}
              size="large"
              onChange={setQuantity}
            />
          </Part>
          <Part title="แป้นตัวเลข">
            <output className={styles.amount} aria-label="ตัวเลขที่กด">
              {digits || '0'}
            </output>
            <Keypad
              onKey={(key) =>
                setDigits((old) =>
                  key === 'backspace' ? old.slice(0, -1) : (old + key).slice(0, 6),
                )
              }
            />
          </Part>
          <Part title="สถานะและข้อความ">
            <div className={styles.row}>
              {[
                { isOffline: false, waiting: 0, needsAttention: false },
                { isOffline: true, waiting: 3, needsAttention: false },
                { isOffline: false, waiting: 3, needsAttention: true },
              ].map((status) => (
                <SyncStatus
                  key={`${status.isOffline}${status.needsAttention}`}
                  {...status}
                  onClick={() => setDialogOpen(true)}
                />
              ))}
            </div>
            <Notice>ดูในแอปธนาคารของร้านว่าเงินเข้าแล้ว ก่อนกดปิดบิล</Notice>
            <Notice tone="error" icon="print">
              เครื่องพิมพ์ไม่ตอบ บิลบันทึกแล้ว ไม่ต้องคิดเงินใหม่ ตรวจว่าเปิดเครื่องพิมพ์และมีกระดาษ
            </Notice>
          </Part>
        </div>
      </div>
      {dialogOpen && (
        <Dialog title="ใส่รหัสเจ้าของ" onClose={() => setDialogOpen(false)}>
          <p>ส่วนลด 15% เกินเพดาน 10% ของคนขาย</p>
          <Keypad doubleZero={false} onKey={() => {}} />
        </Dialog>
      )}
    </AppShell>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('ไม่พบ #root');

createRoot(root).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
