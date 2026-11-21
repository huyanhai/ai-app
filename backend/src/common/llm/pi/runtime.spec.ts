import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

it('uses the real Pi providers for prompts, structured output and agent tools', () => {
  // A child process bypasses Jest's Pi stubs and exercises the actual ESM packages.
  const output = execFileSync(
    process.execPath,
    [resolve(__dirname, '../../../../test/pi-runtime-smoke.cjs')],
    { encoding: 'utf8', timeout: 20_000 },
  );
  expect(output).toContain('Pi runtime smoke passed');
}, 30_000);
