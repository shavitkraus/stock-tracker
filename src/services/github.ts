// GitHub integration (spec §6.4): read quotes.json from the `data` branch, write symbols.json,
// trigger the quotes workflow. Everything takes `fetchImpl` so it can be unit-tested.

export interface GithubConfig {
  owner: string;
  repo: string;
  /** Fine-grained token; optional. Without it only reading works. */
  token?: string;
}

export interface QuoteEntry {
  status: 'OK' | 'FAILED' | 'NOT_FOUND';
  price?: number;
  currency?: string | null;
  asOf?: string | null;
  name?: string | null;
  exchange?: string | null;
  instrumentType?: string | null;
  error?: string;
  lastGood?: { price: number; currency?: string | null; asOf?: string | null };
}

export interface QuotesFile {
  schemaVersion: 1;
  generatedAt: string;
  fx: {
    pair: 'USD/ILS';
    rate: number | null;
    rateDate: string | null;
    source: 'BOI' | 'FRANKFURTER_BOI' | null;
    status: 'OK' | 'FAILED';
  };
  quotes: Record<string, QuoteEntry>;
  /** Set by a run limited to some symbols (workflow input `symbols`): the symbols it fetched. */
  partial?: string[];
}

export interface SymbolsFile {
  schemaVersion: 1;
  updatedAt: string;
  symbols: string[];
}

type FetchLike = typeof fetch;

const API = 'https://api.github.com';
const DATA_BRANCH = 'data';
const WORKFLOW_FILE = 'quotes.yml';

export class GithubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'GithubError';
    this.status = status;
  }
}

/** `https://<owner>.github.io/<repo>/…` → owner and repo; null anywhere else. */
export function detectRepoFromUrl(url: string): { owner: string; repo: string } | null {
  const { hostname, pathname } = new URL(url);
  const host = /^([a-z0-9-]+)\.github\.io$/i.exec(hostname);
  const repo = pathname.split('/').filter(Boolean)[0];
  return host?.[1] && repo ? { owner: host[1], repo } : null;
}

function apiHeaders(cfg: GithubConfig, accept = 'application/vnd.github+json'): HeadersInit {
  return {
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
  };
}

async function failure(res: Response, what: string): Promise<GithubError> {
  let detail = '';
  try {
    detail = ((await res.json()) as { message?: string }).message ?? '';
  } catch {
    // no JSON body
  }
  return new GithubError(res.status, `${what}: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
}

function contentsUrl(cfg: GithubConfig, file: string): string {
  return `${API}/repos/${cfg.owner}/${cfg.repo}/contents/${file}`;
}

/**
 * Reads quotes.json. The raw host is tried first (no rate limit, open CORS) but its CDN can
 * serve a copy up to five minutes old, so `fresh: true` goes straight to the Contents API —
 * used while waiting for a workflow run triggered by "Update now".
 */
export async function readQuotesFile(
  cfg: GithubConfig,
  { fresh = false, fetchImpl = fetch as FetchLike, now = Date.now() } = {},
): Promise<QuotesFile> {
  if (!fresh) {
    try {
      const raw = `https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${DATA_BRANCH}/quotes.json?t=${now}`;
      const res = await fetchImpl(raw, { cache: 'no-store' });
      if (res.ok) return (await res.json()) as QuotesFile;
    } catch {
      // fall through to the API
    }
  }
  const res = await fetchImpl(`${contentsUrl(cfg, 'quotes.json')}?ref=${DATA_BRANCH}&t=${now}`, {
    headers: apiHeaders(cfg, 'application/vnd.github.raw+json'),
    cache: 'no-store',
  });
  if (!res.ok) throw await failure(res, 'Reading quotes.json failed');
  return (await res.json()) as QuotesFile;
}

function toBase64(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The exact text the app writes to symbols.json (also shown for manual pasting when there is no token). */
export function buildSymbolsFile(symbols: Iterable<string>, now = new Date()): string {
  const unique = [...new Set([...symbols].map((s) => s.trim()).filter(Boolean))].sort();
  const file: SymbolsFile = { schemaVersion: 1, updatedAt: now.toISOString(), symbols: unique };
  return JSON.stringify(file, null, 2) + '\n';
}

/** Writes symbols.json to the data branch (PUT with the current blob sha, or create). */
export async function writeSymbolsFile(
  cfg: GithubConfig,
  symbols: Iterable<string>,
  { fetchImpl = fetch as FetchLike, now = new Date() } = {},
): Promise<void> {
  if (!cfg.token) throw new GithubError(401, 'A GitHub token is required to write symbols.json');
  const url = contentsUrl(cfg, 'symbols.json');

  const current = await fetchImpl(`${url}?ref=${DATA_BRANCH}`, { headers: apiHeaders(cfg), cache: 'no-store' });
  let sha: string | undefined;
  if (current.ok) sha = ((await current.json()) as { sha: string }).sha;
  else if (current.status !== 404) throw await failure(current, 'Reading symbols.json failed');

  const res = await fetchImpl(url, {
    method: 'PUT',
    headers: { ...apiHeaders(cfg), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: 'Update symbols',
      branch: DATA_BRANCH,
      content: toBase64(buildSymbolsFile(symbols, now)),
      ...(sha ? { sha } : {}),
    }),
  });
  if (!res.ok) throw await failure(res, 'Writing symbols.json failed');
}

/**
 * Starts the quotes workflow (workflow_dispatch on the default branch). With `symbols` the run
 * fetches only those (workflow input `symbols`, comma separated) and keeps every other entry of
 * quotes.json as it was. A workflow file without that input answers 422; the run is then started
 * for every symbol instead, and the caller still applies only the ones it asked for.
 */
export async function dispatchQuotesWorkflow(
  cfg: GithubConfig,
  { fetchImpl = fetch as FetchLike, ref = 'main', symbols = [] as readonly string[] } = {},
): Promise<void> {
  if (!cfg.token) throw new GithubError(401, 'A GitHub token is required to trigger the workflow');
  const post = (body: unknown) =>
    fetchImpl(`${API}/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: 'POST',
      headers: { ...apiHeaders(cfg), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const list = [...new Set(symbols.map((s) => s.trim()).filter(Boolean))];
  let res = await post(list.length ? { ref, inputs: { symbols: list.join(',') } } : { ref });
  if (res.status === 422 && list.length) res = await post({ ref });
  if (!res.ok) throw await failure(res, 'Triggering the quotes workflow failed');
}

export interface ConnectionTest {
  repoFound: boolean;
  canWrite: boolean;
  defaultBranch: string | null;
}

/** "Test connection" in Settings: is the repository reachable and may the token write to it? */
export async function testConnection(
  cfg: GithubConfig,
  { fetchImpl = fetch as FetchLike } = {},
): Promise<ConnectionTest> {
  const res = await fetchImpl(`${API}/repos/${cfg.owner}/${cfg.repo}`, { headers: apiHeaders(cfg), cache: 'no-store' });
  if (res.status === 404) return { repoFound: false, canWrite: false, defaultBranch: null };
  if (!res.ok) throw await failure(res, 'Connection test failed');
  const body = (await res.json()) as { default_branch?: string; permissions?: { push?: boolean } };
  return {
    repoFound: true,
    canWrite: Boolean(cfg.token && body.permissions?.push),
    defaultBranch: body.default_branch ?? null,
  };
}

/**
 * "Update now" (all symbols, or only `symbols`): trigger the workflow, then poll quotes.json until generatedAt changes.
 * Returns the new file, or null on timeout.
 */
export async function updateNow(
  cfg: GithubConfig,
  previousGeneratedAt: string | null,
  {
    fetchImpl = fetch as FetchLike,
    intervalMs = 10_000,
    timeoutMs = 240_000,
    wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    onPoll = (_elapsedMs: number) => {},
    /** Only these quote symbols (empty = all). */
    symbols = [] as readonly string[],
  } = {},
): Promise<QuotesFile | null> {
  if (!cfg.token) return readQuotesFile(cfg, { fetchImpl });
  await dispatchQuotesWorkflow(cfg, { fetchImpl, symbols });
  for (let elapsed = intervalMs; elapsed <= timeoutMs; elapsed += intervalMs) {
    await wait(intervalMs);
    onPoll(elapsed);
    try {
      const file = await readQuotesFile(cfg, { fresh: true, fetchImpl });
      if (file.generatedAt !== previousGeneratedAt) return file;
    } catch {
      // quotes.json may not exist yet on the very first run; keep polling
    }
  }
  return null;
}
