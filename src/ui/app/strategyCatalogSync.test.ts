import { describe, expect, it, vi } from 'vitest';
import { createCatalogSyncRunner } from './strategyCatalogSync';

describe('createCatalogSyncRunner', () => {
  it('syncs once, joins a run in progress, and refreshes only when rows changed', async () => {
    const sync = vi.fn(async () => 3);
    const onChanged = vi.fn();
    const r = createCatalogSyncRunner(sync, onChanged);
    await Promise.all([r.run(), r.run()]);
    await r.run();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);

    const quiet = vi.fn();
    const r2 = createCatalogSyncRunner(async () => 0, quiet);
    await r2.run();
    expect(quiet).not.toHaveBeenCalled();
  });

  it('retries after a failure', async () => {
    const sync = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(1);
    const onError = vi.fn();
    const onChanged = vi.fn();
    const r = createCatalogSyncRunner(sync, onChanged, onError);
    await r.run();
    expect(onError).toHaveBeenCalledTimes(1);
    await r.run();
    expect(sync).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
