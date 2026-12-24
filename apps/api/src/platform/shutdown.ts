type Options = {
  close: () => Promise<void>;
  timeoutMs: number;
  onError: (error: unknown) => void;
};

/** โฮสต์ส่ง SIGTERM ก่อนเปลี่ยนรุ่น จึงต้องทำคำขอที่ค้างให้จบก่อนปิด */
export function shutdownOnSignal({ close, timeoutMs, onError }: Options): void {
  let closing = false;
  const handle = () => {
    if (closing) return;
    closing = true;
    setTimeout(() => {
      onError(new Error(`ปิดไม่เสร็จใน ${timeoutMs} ms`));
      process.exit(1);
    }, timeoutMs).unref();
    close().then(
      () => process.exit(0),
      (error: unknown) => {
        onError(error);
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', handle);
  process.on('SIGINT', handle);
}
