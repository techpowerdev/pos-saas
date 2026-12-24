const ICON_PATHS = {
  back: 'M11 5l-7 7 7 7M4 12h16',
  bill: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  bin: 'M5 7h14M10 4h4M7 7l1 13h8l1-13M10 11v5M14 11v5',
  close: 'M6 6l12 12M18 6L6 18',
  cloud: 'M7 18a4 4 0 010-8 5 5 0 019.6-1A4.500 4.500 0 0117 18z',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3',
  minus: 'M5 12h14',
  ok: 'M12 3a9 9 0 100 18 9 9 0 000-18zM8 12l3 3 5-6',
  plus: 'M12 5v14M5 12h14',
  print: 'M7 9V4h10v5M5 9h14v8H5zM8 14h8v6H8z',
  product: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  report: 'M5 20V11M12 20V4M19 20v-6',
  sale: 'M4 5h16v14H4zM4 10h16M10 10v9',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 8v8M12 8v8M16 8v8',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l4 4',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  shift: 'M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4l3 2',
  tag: 'M4 12V4h8l8 8-8 8zM8 8v.5',
  warning: 'M12 4l9 16H3zM12 10v4M12 17v.5',
};

export type IconName = keyof typeof ICON_PATHS;

/** ไอคอนเป็นภาพประกอบเสมอ ความหมายต้องอยู่ในข้อความหรือ label ข้าง ๆ */
export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flex: 'none' }}
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}
