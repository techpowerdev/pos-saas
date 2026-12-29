type Assets = { fetch(request: Request): Promise<Response> };
/** ASSETS คือไฟล์หน้าเว็บที่ build แล้ว ส่วนค่าอื่นตั้งตอนปล่อยรุ่น */
type Env = Record<'ASSETS', Assets> & Record<'API_URL' | 'FRONT_PROXY_KEY', string>;

/** ทำงานเฉพาะเส้นทางใน `run_worker_first` ไฟล์อื่น Cloudflare ส่งเองโดยไม่นับโควตา */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, search } = new URL(request.url);
    // ปิดการ redirect ของ Cloudflare ไว้ เพราะแอปที่ติดตั้งแล้วเปิดคำตอบที่ถูก redirect ไม่ได้
    if (pathname === '/') return env.ASSETS.fetch(new Request(new URL('/index.html', request.url)));

    const target = new URL(env.API_URL);
    target.pathname = pathname;
    target.search = search;
    const forwarded = new Request(target, request);
    // ทับค่าที่ผู้ใช้อาจปลอมมา ส่วน cf-connecting-ip นั้น Cloudflare ใส่เอง
    forwarded.headers.set('x-pos-client-ip', request.headers.get('cf-connecting-ip') ?? '');
    forwarded.headers.set('x-pos-proxy-key', env.FRONT_PROXY_KEY);
    return fetch(forwarded, { redirect: 'manual' });
  },
};
