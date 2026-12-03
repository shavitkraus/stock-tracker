import { describe, expect, it, vi } from 'vitest';
import { lookupMaster, readMasterFile, type MasterFile } from './master';

const MASTER: MasterFile = {
  schemaVersion: 1,
  generatedAt: '2026-12-01T04:41:00Z',
  count: 2,
  securities: [
    { symbol: 'BRK.B', name: 'Berkshire Hathaway Inc. Class B', exchange: 'NYSE', etf: false },
    { symbol: 'IWM', name: 'iShares Russell 2000 ETF', exchange: 'NYSE_ARCA', etf: true },
  ],
};
const cfg = { owner: 'me', repo: 'stocks' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('readMasterFile', () => {
  it('reads the raw file first', async () => {
    const fetchImpl = vi.fn(async () => json(200, MASTER));
    expect(await readMasterFile(cfg, { fetchImpl: fetchImpl as unknown as typeof fetch, now: 1 })).toEqual(MASTER);
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toBe(
      'https://raw.githubusercontent.com/me/stocks/data/securities-master.json?t=1',
    );
  });

  it('falls back to the Contents API, then fails with GithubError', async () => {
    const urls: string[] = [];
    const ok = (async (url: string) => {
      urls.push(url);
      return url.startsWith('https://raw.') ? json(404, {}) : json(200, MASTER);
    }) as unknown as typeof fetch;
    expect((await readMasterFile(cfg, { fetchImpl: ok, now: 2 })).count).toBe(2);
    expect(urls[1]).toBe('https://api.github.com/repos/me/stocks/contents/securities-master.json?ref=data&t=2');

    const down = (async () => json(404, {})) as unknown as typeof fetch;
    await expect(readMasterFile(cfg, { fetchImpl: down })).rejects.toThrow(/HTTP 404/);
  });
});

describe('lookupMaster', () => {
  it('finds case-insensitively and maps "-" to "."', () => {
    expect(lookupMaster(MASTER, 'iwm')?.exchange).toBe('NYSE_ARCA');
    expect(lookupMaster(MASTER, 'BRK-B')?.symbol).toBe('BRK.B');
    expect(lookupMaster(MASTER, 'XXX')).toBeUndefined();
    expect(lookupMaster(null, 'IWM')).toBeUndefined();
  });
});
