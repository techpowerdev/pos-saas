const isApple = () =>
  /iPhone|iPad/.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

/** เบราว์เซอร์อาจยังอ่านไฟล์อยู่หลังกดดาวน์โหลด */
const KEEP_URL_MS = 60_000;

/**
 * iPhone และ iPad ต้องบันทึกจากเมนูแชร์ ซึ่งเปิดได้เฉพาะตอนแตะ
 * แอปที่ติดตั้งไว้ดาวน์โหลดตรง ๆ แล้วค้างที่หน้าเปิดไฟล์ได้
 */
export const mustShare = (file: File): boolean =>
  isApple() && (navigator.canShare?.({ files: [file] }) ?? false);

export async function saveFile(file: File): Promise<void> {
  if (mustShare(file)) {
    await navigator.share({ files: [file] }).catch((error: unknown) => {
      // ปิดเมนูแชร์เองไม่ใช่ข้อผิดพลาด
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
    });
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), KEEP_URL_MS);
}
