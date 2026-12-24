import { expect, it } from 'vitest';
import { reasonName, signed } from './stock-text.ts';

it('จำนวนที่เปลี่ยนมีเครื่องหมายเสมอ และเหตุผลที่ไม่รู้จักไม่ทำให้พัง', () => {
  expect([12_000, -850, 1_200_500].map(signed)).toEqual(['+12', '−0.85', '+1,200.5']);
  expect([reasonName('waste'), reasonName('toString')]).toEqual(['ของเสีย', 'เรื่องอื่น']);
});
