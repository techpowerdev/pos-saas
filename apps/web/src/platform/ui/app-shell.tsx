import type { ReactNode } from 'react';
import styles from './app-shell.module.css';
import { Icon, type IconName } from './icon.tsx';

export type NavItem<Id extends string> = {
  id: Id;
  label: string;
  icon: IconName;
  /** ไม่แสดงในเมนูล่างของมือถือ */
  tabletOnly?: boolean;
};

type AppShellProps<Id extends string> = {
  items: readonly NavItem<Id>[];
  current: Id;
  onNavigate: (id: Id) => void;
  children: ReactNode;
};

/** โครงหน้าหลัก เมนูลอยด้านซ้ายบนแท็บเล็ต และอยู่ล่างบนมือถือ */
export function AppShell<Id extends string>({
  items,
  current,
  onNavigate,
  children,
}: AppShellProps<Id>) {
  return (
    <div className={styles.shell}>
      <nav className={styles.nav} aria-label="เมนูหลัก">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={styles.item}
            aria-current={item.id === current ? 'page' : undefined}
            data-tablet-only={item.tabletOnly ? '' : undefined}
            onClick={() => onNavigate(item.id)}
          >
            <Icon name={item.icon} size={26} />
            {item.label}
          </button>
        ))}
      </nav>
      <main className={styles.content}>{children}</main>
    </div>
  );
}
