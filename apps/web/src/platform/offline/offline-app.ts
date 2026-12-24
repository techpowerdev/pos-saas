const UPDATE_CHECK_MS = 60 * 60 * 1000;

/** สั่งให้รุ่นที่รออยู่เริ่มทำงาน แล้วโหลดหน้านี้ใหม่ เรียกเมื่อไม่มีบิลค้างในหน้าจอเท่านั้น */
export type ApplyUpdate = () => void;

function applyWaiting(worker: ServiceWorker): void {
  // อีกแท็บสั่งเปลี่ยนรุ่นไปก่อนแล้ว หรือมีรุ่นที่ใหม่กว่ามาแทน
  if (worker.state === 'activated' || worker.state === 'redundant') {
    location.reload();
    return;
  }
  worker.addEventListener('statechange', () => {
    if (worker.state === 'activated') location.reload();
  });
  worker.postMessage('activate');
}

/**
 * เก็บไฟล์ของแอปไว้ในเครื่องเพื่อเปิดตอนไม่มีเน็ต
 * รุ่นใหม่จะรอจนปิดทุกแท็บ หรือจนกว่าจะเรียกฟังก์ชันที่ได้จาก `onUpdateReady`
 */
export async function startOfflineApp(
  onUpdateReady: (apply: ApplyUpdate) => void = () => {},
): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  let registration: ServiceWorkerRegistration;
  try {
    registration = await navigator.serviceWorker.register('/sw.js');
  } catch {
    // ไม่มีเน็ตหรือเบราว์เซอร์ไม่อนุญาต แอปยังใช้ต่อได้ และจะลองใหม่เมื่อเปิดครั้งหน้า
    return;
  }

  const announce = (worker: ServiceWorker) => onUpdateReady(() => applyWaiting(worker));
  if (registration.waiting) announce(registration.waiting);
  const watch = (worker: ServiceWorker | null) => {
    worker?.addEventListener('statechange', () => {
      // ครั้งแรกที่ติดตั้งไม่มีรุ่นเดิม จึงไม่ใช่การอัปเดต
      if (worker.state === 'installed' && registration.active) announce(worker);
    });
  };
  watch(registration.installing);
  registration.addEventListener('updatefound', () => watch(registration.installing));

  // หน้าขายเปิดค้างได้หลายวัน เบราว์เซอร์จึงไม่ได้ตรวจรุ่นใหม่ให้เอง
  setInterval(() => void registration.update().catch(() => {}), UPDATE_CHECK_MS);
}
