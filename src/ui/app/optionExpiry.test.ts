import { describe, expect, it, vi } from 'vitest';
import { createExpiryRunner } from './optionExpiry';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createExpiryRunner', () => {
  it('never runs twice concurrently: a second call joins the run in progress', async () => {
    const d = deferred<number[]>();
    const expire = vi.fn(() => d.promise);
    const onExpired = vi.fn();
    const runner = createExpiryRunner(expire, onExpired);
    const a = runner.check('2026-12-04');
    const b = runner.check('2026-12-04');
    const c = runner.check('2026-12-05');
    expect(expire).toHaveBeenCalledTimes(1);
    d.resolve([3]);
    await Promise.all([a, b, c]);
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(onExpired).toHaveBeenCalledWith([3]);
  });

  it('runs once per day and again when the day changes', async () => {
    const expire = vi.fn(async () => [] as number[]);
    const onExpired = vi.fn();
    const runner = createExpiryRunner(expire, onExpired);
    await runner.check('2026-12-04');
    await runner.check('2026-12-04');
    expect(expire).toHaveBeenCalledTimes(1);
    await runner.check('2026-12-05');
    expect(expire).toHaveBeenCalledTimes(2);
    expect(expire).toHaveBeenLastCalledWith('2026-12-05');
    // Nothing expired: no refresh.
    expect(onExpired).not.toHaveBeenCalled();
  });

  it('reports a failure, retries on the next call and reports the recovery', async () => {
    const expire = vi.fn().mockRejectedValueOnce(new Error('db busy')).mockResolvedValueOnce([1, 2]);
    const onExpired = vi.fn();
    const onError = vi.fn();
    const onOk = vi.fn();
    const runner = createExpiryRunner(expire, onExpired, onError, onOk);
    await runner.check('2026-12-04');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onOk).not.toHaveBeenCalled();
    expect(onExpired).not.toHaveBeenCalled();
    await runner.check('2026-12-04');
    expect(expire).toHaveBeenCalledTimes(2);
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(onExpired).toHaveBeenCalledWith([1, 2]);
  });

  it('a run joined across midnight is followed by a run for the new day on the next call', async () => {
    const d = deferred<number[]>();
    const expire = vi.fn().mockReturnValueOnce(d.promise).mockResolvedValue([]);
    const runner = createExpiryRunner(expire, vi.fn());
    const first = runner.check('2026-12-04');
    const joined = runner.check('2026-12-05');
    d.resolve([]);
    await Promise.all([first, joined]);
    expect(expire).toHaveBeenCalledTimes(1);
    await runner.check('2026-12-05');
    expect(expire).toHaveBeenCalledTimes(2);
    expect(expire).toHaveBeenLastCalledWith('2026-12-05');
  });
});
