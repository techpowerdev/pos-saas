import { isIPv6 } from 'node:net';

/**
 * ผู้ใช้หนึ่งรายมักได้ IPv6 ทั้งวง /64 และเปลี่ยนที่อยู่ในวงได้เอง จึงนับทั้งวงเป็นหนึ่ง
 * ส่วน IPv4 ที่เขียนในรูป IPv6 ให้นับเป็น IPv4 เดิม
 */
export function clientNetwork(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = (ip.split('%')[0] ?? '').split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : 8 - start.length - end.length;
  const groups = [...start, ...Array<string>(Math.max(missing, 0)).fill('0'), ...end];
  const network = groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16));
  return `${network.join(':')}::/64`;
}
