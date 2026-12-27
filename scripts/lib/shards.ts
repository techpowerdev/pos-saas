import { statSync } from 'node:fs';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

export type SizedFile = { path: string; size: number };

/**
 * แบ่งไฟล์ให้ขนาดรวมของแต่ละส่วนใกล้กัน โดยวางไฟล์ใหญ่ก่อนในส่วนที่ยังเล็กที่สุด
 * แต่ละเครื่องคิดเองแยกกัน ผลจึงต้องไม่ขึ้นกับลำดับของ `files`
 */
export function splitBySize<T extends SizedFile>(files: readonly T[], count: number): T[][] {
  const shards = Array.from({ length: count }, () => ({ size: 0, files: [] as T[] }));
  const largestFirst = files.toSorted((a, b) => b.size - a.size || (a.path < b.path ? -1 : 1));
  for (const file of largestFirst) {
    const smallest = shards.reduce((least, shard) => (shard.size < least.size ? shard : least));
    smallest.size += file.size;
    smallest.files.push(file);
  }
  return shards.map((shard) => shard.files);
}

/** ใช้กับ `--shard` แทนค่าเริ่มต้นที่แบ่งตามจำนวนไฟล์ */
export class SizeSequencer extends BaseSequencer {
  override async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (!shard) return specs;
    const files = specs.map((spec) => ({
      spec,
      path: `${spec.project.name} ${spec.moduleId}`,
      size: statSync(spec.moduleId).size,
    }));
    return (splitBySize(files, shard.count)[shard.index - 1] ?? []).map(({ spec }) => spec);
  }
}
