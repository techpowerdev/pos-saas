import { compose } from './compose.ts';

export async function setup(): Promise<void> {
  await compose('down', '-v');
  await compose('up', '-d', '--no-build', '--wait');
}

export async function teardown(): Promise<void> {
  await compose('down', '-v');
}
