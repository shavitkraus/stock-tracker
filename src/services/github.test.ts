import { describe, expect, it } from 'vitest';
import {
  buildSymbolsFile,
  detectRepoFromUrl,
  dispatchQuotesWorkflow,
  readQuotesFile,
  testConnection,
  updateNow,
  writeSymbolsFile,
  type QuotesFile,
} from './github';

const cfg = { owner: 'someone', repo: 'stock-tracker', token: 'test-token' };
const quotes = (generatedAt: string): QuotesFile => ({
  schemaVersion: 1,
  generatedAt,
  fx: { pair: 'USD/ILS', rate: 3.199, rateDate: '2026-11-13', source: 'BOI', status: 'OK' },
  quotes: {},
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

interface Call {
  url: string;
  init?: RequestInit;
}
function recorder(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe('detectRepoFromUrl', () => {
  it('reads owner and repo from a Pages URL', () => {
    expect(detectRepoFromUrl('https://someone.github.io/stock-tracker/#/data')).toEqual({
      owner: 'someone',
      repo: 'stock-tracker',
    });
  });
  it('returns null on localhost', () => {
    expect(detectRepoFromUrl('http://localhost:5173/')).toBeNull();
  });
});

describe('readQuotesFile', () => {
  it('reads from the raw host with a cache-busting parameter', async () => {
    const { calls, fetchImpl } = recorder(() => json(200, quotes('2026-11-15T07:17:42Z')));
    const file = await readQuotesFile(cfg, { fetchImpl, now: 123 });
    expect(file.generatedAt).toBe('2026-11-15T07:17:42Z');
    expect(calls[0]!.url).toBe('https://raw.githubusercontent.com/someone/stock-tracker/data/quotes.json?t=123');
  });

  it('falls back to the Contents API when the raw host fails', async () => {
    const { calls, fetchImpl } = recorder(({ url }) =>
      url.startsWith('https://raw.') ? json(503, {}) : json(200, quotes('2026-11-15T08:17:00Z')),
    );
    const file = await readQuotesFile(cfg, { fetchImpl, now: 1 });
    expect(file.generatedAt).toBe('2026-11-15T08:17:00Z');
    expect(calls[1]!.url).toBe('https://api.github.com/repos/someone/stock-tracker/contents/quotes.json?ref=data&t=1');
    expect(new Headers(calls[1]!.init?.headers).get('Accept')).toBe('application/vnd.github.raw+json');
  });

  it('reports the HTTP status when both fail', async () => {
    const { fetchImpl } = recorder(() => json(404, { message: 'Not Found' }));
    await expect(readQuotesFile(cfg, { fetchImpl })).rejects.toThrow('HTTP 404 — Not Found');
  });
});

describe('writeSymbolsFile', () => {
  const now = new Date('2026-11-15T07:01:00Z');

  it('sorts and de-duplicates symbols', () => {
    expect(JSON.parse(buildSymbolsFile(['TEVA.TA', 'NVDA', ' NVDA ', ''], now))).toEqual({
      schemaVersion: 1,
      updatedAt: '2026-11-15T07:01:00.000Z',
      symbols: ['NVDA', 'TEVA.TA'],
    });
  });

  it('PUTs with the current sha on the data branch', async () => {
    const { calls, fetchImpl } = recorder(({ init }) =>
      init?.method === 'PUT' ? json(200, {}) : json(200, { sha: 'abc123' }),
    );
    await writeSymbolsFile(cfg, ['NVDA'], { fetchImpl, now });
    const put = calls[1]!;
    const body = JSON.parse(String(put.init?.body)) as { branch: string; sha: string; content: string };
    expect(put.url).toBe('https://api.github.com/repos/someone/stock-tracker/contents/symbols.json');
    expect(body.branch).toBe('data');
    expect(body.sha).toBe('abc123');
    expect(JSON.parse(atob(body.content))).toMatchObject({ symbols: ['NVDA'] });
    expect(new Headers(put.init?.headers).get('Authorization')).toBe('Bearer test-token');
  });

  it('creates the file when it does not exist yet', async () => {
    const { calls, fetchImpl } = recorder(({ init }) =>
      init?.method === 'PUT' ? json(201, {}) : json(404, { message: 'Not Found' }),
    );
    await writeSymbolsFile(cfg, ['NVDA'], { fetchImpl, now });
    expect(JSON.parse(String(calls[1]!.init?.body))).not.toHaveProperty('sha');
  });

  it('refuses without a token', async () => {
    const { fetchImpl } = recorder(() => json(200, {}));
    await expect(writeSymbolsFile({ owner: 'a', repo: 'b' }, ['NVDA'], { fetchImpl })).rejects.toThrow('token');
  });
});

describe('workflow', () => {
  it('dispatches quotes.yml on main', async () => {
    const { calls, fetchImpl } = recorder(() => new Response(null, { status: 204 }));
    await dispatchQuotesWorkflow(cfg, { fetchImpl });
    expect(calls[0]!.url).toBe(
      'https://api.github.com/repos/someone/stock-tracker/actions/workflows/quotes.yml/dispatches',
    );
    expect(calls[0]!.init?.body).toBe('{"ref":"main"}');
  });

  it('passes the symbols input for a single-security refresh', async () => {
    const { calls, fetchImpl } = recorder(() => new Response(null, { status: 204 }));
    await dispatchQuotesWorkflow(cfg, { fetchImpl, symbols: ['TEVA.TA', ' TEVA.TA ', ''] });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ ref: 'main', inputs: { symbols: 'TEVA.TA' } });
  });

  it('falls back to a full run when the workflow file has no symbols input (422)', async () => {
    const { calls, fetchImpl } = recorder(({ init }) =>
      String(init?.body).includes('inputs') ? json(422, { message: 'Unexpected inputs provided: ["symbols"]' }) : new Response(null, { status: 204 }),
    );
    await dispatchQuotesWorkflow(cfg, { fetchImpl, symbols: ['NVDA'] });
    expect(calls.map((c) => c.init?.body)).toEqual(['{"ref":"main","inputs":{"symbols":"NVDA"}}', '{"ref":"main"}']);
  });

  it('updateNow forwards the symbols to the dispatch', async () => {
    const { calls, fetchImpl } = recorder(({ init }) => (init?.method === 'POST' ? new Response(null, { status: 204 }) : json(200, quotes('new'))));
    await updateNow(cfg, 'old', { fetchImpl, wait: async () => {}, symbols: ['NVDA'] });
    const post = calls.find((c) => c.init?.method === 'POST')!;
    expect(JSON.parse(String(post.init?.body)).inputs).toEqual({ symbols: 'NVDA' });
  });

  it('updateNow polls the API until generatedAt changes', async () => {
    let reads = 0;
    const { fetchImpl } = recorder(({ init }) => {
      if (init?.method === 'POST') return new Response(null, { status: 204 });
      reads++;
      return json(200, quotes(reads < 3 ? 'old' : 'new'));
    });
    const polls: number[] = [];
    const file = await updateNow(cfg, 'old', { fetchImpl, wait: async () => {}, onPoll: (ms) => polls.push(ms) });
    expect(file?.generatedAt).toBe('new');
    expect(polls).toEqual([10_000, 20_000, 30_000]);
  });

  it('updateNow gives up after the timeout', async () => {
    const { fetchImpl } = recorder(({ init }) =>
      init?.method === 'POST' ? new Response(null, { status: 204 }) : json(200, quotes('old')),
    );
    expect(await updateNow(cfg, 'old', { fetchImpl, wait: async () => {} })).toBeNull();
  });
});

describe('testConnection', () => {
  it('reports write access', async () => {
    const { fetchImpl } = recorder(() => json(200, { default_branch: 'main', permissions: { push: true } }));
    expect(await testConnection(cfg, { fetchImpl })).toEqual({ repoFound: true, canWrite: true, defaultBranch: 'main' });
  });
  it('reports a missing repository', async () => {
    const { fetchImpl } = recorder(() => json(404, {}));
    expect(await testConnection(cfg, { fetchImpl })).toEqual({ repoFound: false, canWrite: false, defaultBranch: null });
  });
});
