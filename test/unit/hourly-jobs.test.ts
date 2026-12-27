import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HourlyJobs } from '../../src/shared/hourly-jobs.js';

const HOUR = 60 * 60 * 1000;

describe('hourly jobs', () => {
  let jobs: HourlyJobs;

  beforeEach(() => {
    vi.useFakeTimers();
    jobs = new HourlyJobs();
  });

  afterEach(() => {
    jobs.onApplicationShutdown();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs each job every hour, until the backend shuts down', async () => {
    const first = vi.fn(() => Promise.resolve());
    const second = vi.fn(() => Promise.resolve());
    jobs.start('The first job', first);
    jobs.start('The second job', second);

    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(first).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(first).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);

    jobs.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("logs only the name of a failed run's error, and runs again an hour later", async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
    const run = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new TypeError('Ana'));
    jobs.start('The cleanup', run);

    await vi.advanceTimersByTimeAsync(HOUR);
    expect(warn.mock.calls).toEqual([['The cleanup failed', { error: 'TypeError' }]]);

    await vi.advanceTimersByTimeAsync(HOUR);
    expect(run).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
