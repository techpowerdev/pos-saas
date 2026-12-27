import { expect, it } from 'vitest';
import { splitBySize } from './shards.ts';

const files = [90, 10, 50, 50, 40, 30, 20, 10].map((size, n) => ({ path: `${n}.test.ts`, size }));

it.each([1, 2, 3, 4, 10])('แบ่ง %i ส่วน ทุกไฟล์อยู่ในส่วนเดียว', (count) => {
  const shards = splitBySize(files, count);
  expect(shards).toHaveLength(count);
  const paths = shards.flat().map(({ path }) => path);
  expect(paths.toSorted()).toEqual(files.map(({ path }) => path));
});

it('ขนาดรวมของแต่ละส่วนใกล้กัน', () => {
  const sizes = splitBySize(files, 3).map((shard) =>
    shard.reduce((sum, { size }) => sum + size, 0),
  );
  expect(sizes).toEqual([100, 100, 100]);
});

it('ลำดับไฟล์ที่ได้มาไม่เปลี่ยนผล เพราะแต่ละเครื่องแบ่งเอง', () => {
  expect(splitBySize(files.toReversed(), 3)).toEqual(splitBySize(files, 3));
});
