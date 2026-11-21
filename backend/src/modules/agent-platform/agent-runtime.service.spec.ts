import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import { AgentRuntimeService } from './agent-runtime.service';

it('loads the embedded ESM runtime without listening and preserves sessions across restarts', () => {
  const output = execFileSync(
    process.execPath,
    [resolve(__dirname, '../../../test/embedded-agent-smoke.cjs')],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );
  expect(output).toContain('Embedded Agent smoke passed');
}, 40_000);

describe('generation completion notifications', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('retries a transient runtime error and passes opaque task IDs unchanged', async () => {
    jest.useFakeTimers();
    const taskSettled = jest.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(true);
    const service = new AgentRuntimeService();
    (service as any).runtime = { engine: { taskSettled } };

    const notification = service.taskSettled('123', 'cmjob1234567890123456789012', 'succeeded');
    await jest.advanceTimersByTimeAsync(100);
    await notification;

    expect(taskSettled).toHaveBeenCalledTimes(2);
    expect(taskSettled).toHaveBeenLastCalledWith('123', 'cmjob1234567890123456789012', 'succeeded');
  });

  it('leaves recovery to the persisted watch after bounded retries', async () => {
    jest.useFakeTimers();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const taskSettled = jest.fn().mockRejectedValue(new Error('busy'));
    const service = new AgentRuntimeService();
    (service as any).runtime = { engine: { taskSettled } };

    const notification = service.taskSettled('123', 'job-cuid', 'failed');
    await jest.advanceTimersByTimeAsync(300);
    await expect(notification).resolves.toBeUndefined();

    expect(taskSettled).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
