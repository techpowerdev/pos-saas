import type { Catalog, CatalogCategory } from '@pos/core';
import { type FormEvent, useMemo, useState } from 'react';
import { Button, Card, Dialog, Icon, Notice, TextField } from '../platform/index.ts';
import { BackHeading } from './back-heading.tsx';
import styles from './catalog.module.css';
import { type CatalogClient, type Connection, codeOf } from './connection.ts';
import { useTask } from './use-task.ts';

type CategoryPageProps = {
  catalog: Catalog;
  offline: boolean;
  client: CatalogClient;
  messageOf: Connection['messageOf'];
  onChanged: (categories: CatalogCategory[]) => void;
  reload: () => Promise<void>;
  onBack: () => void;
};

type Open =
  | { type: 'add'; id: string }
  /** `category` คือค่าตอนเปิดหน้าต่าง ใช้ดูว่าคนอื่นเปลี่ยนชื่อไปแล้วหรือไม่ */
  | { type: 'edit' | 'archive'; category: CatalogCategory };

export function CategoryPage(props: CategoryPageProps) {
  const { catalog, offline, client, messageOf, onChanged, reload, onBack } = props;
  const { categories } = catalog;
  const [open, setOpen] = useState<Open | null>(null);
  const [name, setName] = useState('');
  const { busy, error, setError, run } = useTask(messageOf);
  const counts = useMemo(() => countByCategory(catalog), [catalog]);
  const disabled = busy || offline;

  const show = (next: Open | null) => {
    setError(null);
    setName(next?.type === 'edit' ? next.category.name : '');
    setOpen(next);
  };

  /** ทำกับค่าล่าสุดเมื่อมีคนแก้ก่อน ยกเว้นคนนั้นเปลี่ยนชื่อ ซึ่งต้องให้ผู้ใช้เห็นก่อน จึงคืน `false` */
  const withLatest = async (
    category: CatalogCategory,
    work: (category: CatalogCategory) => Promise<unknown>,
  ): Promise<boolean> => {
    try {
      await work(category);
      return true;
    } catch (caught) {
      if (codeOf(caught) !== 'category_changed') throw caught;
      const latest = (await client.catalog()).categories.find(({ id }) => id === category.id);
      if (!latest || latest.name === name.trim()) return true;
      if (latest.name !== category.name) {
        setOpen((now) => (now && 'category' in now ? { ...now, category: latest } : now));
        setError(`มีคนเปลี่ยนชื่อหมวดนี้เป็น “${latest.name}” ก่อนคุณ ถ้ายังต้องการให้กดอีกครั้ง`);
        return false;
      }
      await work(latest);
      return true;
    }
  };

  const save = () =>
    run(async () => {
      if (open?.type === 'add') {
        const saved = await client.addCategory(open.id, name);
        // คำสั่งก่อนหน้าสำเร็จแล้วแต่คำตอบไม่กลับมา แล้วผู้ใช้เปลี่ยนชื่อก่อนกดอีกครั้ง
        if (saved.name !== name.trim()) await client.renameCategory(saved, name);
      } else if (open?.type === 'edit') {
        const rename = (category: CatalogCategory) => client.renameCategory(category, name);
        if (!(await withLatest(open.category, rename))) return;
      }
      await reload();
      show(null);
    });

  const archive = (category: CatalogCategory) =>
    run(async () => {
      try {
        if (!(await withLatest(category, client.archiveCategory))) return;
      } catch (caught) {
        // เลิกใช้ไปแล้ว อาจเป็นคำสั่งก่อนหน้าที่คำตอบไม่กลับมา
        if (codeOf(caught) !== 'category_not_found') throw caught;
      }
      // สินค้าในหมวดเปลี่ยนด้วย จึงโหลดใหม่ทั้งชุด
      await reload();
      show(null);
    });

  const moveUp = (index: number) =>
    run(async () => {
      const ids = categories.map(({ id }) => id);
      const [moved] = ids.splice(index, 1);
      if (!moved) return;
      ids.splice(index - 1, 0, moved);
      try {
        onChanged((await client.orderCategories(ids)).categories);
      } catch (caught) {
        if (codeOf(caught) === 'category_changed') await reload();
        throw caught;
      }
    });

  const notice = offline ? (
    <Notice icon="cloud">ตอนนี้ไม่มีเน็ต แก้หมวดได้เมื่อเน็ตกลับมา</Notice>
  ) : (
    error && <Notice tone="error">{error}</Notice>
  );

  return (
    <>
      <BackHeading onBack={onBack}>จัดการหมวด</BackHeading>
      {!open && notice}
      {categories.length === 0 ? (
        <p className={styles.empty}>ยังไม่มีหมวด สินค้าทั้งหมดอยู่ใน “ไม่มีหมวด”</p>
      ) : (
        <Card>
          <ul className={styles.rows}>
            {categories.map((category, index) => (
              <li key={category.id} className={styles.row}>
                <span className={styles.name}>
                  <strong>{category.name}</strong>
                  <span>{counts.get(category.id) ?? 0} สินค้า</span>
                </span>
                <Button
                  size="small"
                  disabled={disabled || index === 0}
                  aria-label={`เลื่อนขึ้น ${category.name}`}
                  onClick={() => moveUp(index)}
                >
                  เลื่อนขึ้น
                </Button>
                <Button
                  size="small"
                  disabled={disabled}
                  aria-label={`แก้ ${category.name}`}
                  onClick={() => show({ type: 'edit', category })}
                >
                  แก้
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Button disabled={disabled} onClick={() => show({ type: 'add', id: crypto.randomUUID() })}>
        <Icon name="plus" />
        เพิ่มหมวด
      </Button>

      {(open?.type === 'add' || open?.type === 'edit') && (
        <Dialog
          title={open.type === 'add' ? 'เพิ่มหมวด' : `แก้หมวด ${open.category.name}`}
          onClose={() => show(null)}
        >
          <form
            className={styles.form}
            noValidate
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              if (!disabled) save();
            }}
          >
            <TextField
              label="ชื่อหมวด"
              maxLength={60}
              autoComplete="off"
              disabled={busy}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            {notice}
            <Button type="submit" variant="next" disabled={disabled || name.trim() === ''}>
              {busy ? 'กำลังบันทึก' : 'บันทึก'}
            </Button>
          </form>
          {open.type === 'edit' && (
            <Button
              variant="danger"
              disabled={disabled}
              onClick={() => show({ type: 'archive', category: open.category })}
            >
              เลิกใช้หมวดนี้
            </Button>
          )}
        </Dialog>
      )}
      {open?.type === 'archive' && (
        <Dialog title={`เลิกใช้หมวด ${open.category.name}`} onClose={() => show(null)}>
          <p>สินค้า {counts.get(open.category.id) ?? 0} ตัวในหมวดนี้ยังขายได้ และย้ายไปอยู่ “ไม่มีหมวด”</p>
          {notice}
          <Button variant="danger" disabled={disabled} onClick={() => archive(open.category)}>
            เลิกใช้
          </Button>
        </Dialog>
      )}
    </>
  );
}

function countByCategory({ products }: Catalog): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { categoryId } of products) {
    if (categoryId) counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
  }
  return counts;
}
