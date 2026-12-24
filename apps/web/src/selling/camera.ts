import { createHoldGuard } from './scan.ts';

/** ยังไม่อยู่ในชนิดข้อมูลของ TypeScript */
type BarcodeDetector = { detect(image: HTMLVideoElement): Promise<{ rawValue: string }[]> };
type BarcodeDetectorClass = {
  new (options: { formats: string[] }): BarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
};

export type CameraProblem = 'unsupported' | 'denied' | 'unavailable';

const productFormats = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'];
const scanEveryMs = 150;

async function createDetector(): Promise<BarcodeDetector | null> {
  const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
  if (!Detector || !navigator.mediaDevices) return null;
  const supported = await Detector.getSupportedFormats();
  const formats = productFormats.filter((format) => supported.includes(format));
  return formats.length > 0 ? new Detector({ formats }) : null;
}

function problemOf(error: unknown): CameraProblem {
  return error instanceof DOMException && error.name === 'NotAllowedError'
    ? 'denied'
    : 'unavailable';
}

type CameraEvents = {
  onCode: (code: string) => void;
  onProblem: (problem: CameraProblem) => void;
  /** มีหน้าต่างเปิดรอคนอ่านอยู่หรือไม่ */
  isBusy: () => boolean;
};

/** เปิดกล้องหลังและอ่านบาร์โค้ดต่อเนื่องจนกว่าจะสั่งหยุด */
export function startCamera(
  video: HTMLVideoElement,
  { onCode, onProblem, isBusy }: CameraEvents,
): () => void {
  let stopped = false;
  let stream: MediaStream | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    for (const track of stream?.getTracks() ?? []) track.stop();
    video.srcObject = null;
  };

  const run = async () => {
    const detector = await createDetector();
    if (stopped) return;
    if (!detector) return onProblem('unsupported');
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    // ผู้ใช้อาจออกจากหน้าไปแล้วระหว่างที่เบราว์เซอร์ถามสิทธิ์
    if (stopped) return stop();
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (stopped) return;
        stop();
        onProblem('unavailable');
      });
    }
    video.srcObject = stream;
    await video.play();

    const nextCode = createHoldGuard();
    const scan = async () => {
      // บางภาพถอดรหัสไม่ได้ เช่น กล้องยังไม่พร้อม ให้ลองภาพถัดไป
      const found = await detector.detect(video).catch(() => []);
      if (stopped) return;
      const codes = found.map(({ rawValue }) => rawValue);
      const code = nextCode(codes, performance.now(), isBusy());
      if (code !== null) onCode(code);
      timer = setTimeout(scan, scanEveryMs);
    };
    void scan();
  };

  run().catch((error: unknown) => {
    if (stopped) return;
    stop();
    onProblem(problemOf(error));
  });
  return stop;
}
