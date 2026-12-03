// Securities master list (spec §6.5): US listings published by the `master` workflow as
// securities-master.json on the `data` branch. Used to validate and correct exchanges.
import { GithubError, type GithubConfig } from './github';

export type MasterExchange = 'NASDAQ' | 'NYSE' | 'NYSE_ARCA' | 'NYSE_AMERICAN';

export interface MasterEntry {
  symbol: string;
  name: string;
  exchange: MasterExchange;
  etf: boolean;
}

export interface MasterFile {
  schemaVersion: 1;
  generatedAt: string;
  count: number;
  securities: MasterEntry[];
}

type FetchLike = typeof fetch;

const DATA_BRANCH = 'data';
const FILE = 'securities-master.json';

function isMasterFile(body: unknown): body is MasterFile {
  return Boolean(body) && Array.isArray((body as MasterFile).securities);
}

/**
 * Reads securities-master.json: the raw host first (open CORS, no rate limit), then the GitHub
 * Contents API — the same approach as readQuotesFile.
 */
export async function readMasterFile(
  cfg: GithubConfig,
  { fetchImpl = fetch as FetchLike, now = Date.now() } = {},
): Promise<MasterFile> {
  try {
    const raw = `https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${DATA_BRANCH}/${FILE}?t=${now}`;
    const res = await fetchImpl(raw, { cache: 'no-store' });
    if (res.ok) {
      const body: unknown = await res.json();
      if (isMasterFile(body)) return body;
    }
  } catch {
    // fall through to the API
  }
  const res = await fetchImpl(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${FILE}?ref=${DATA_BRANCH}&t=${now}`, {
    headers: {
      Accept: 'application/vnd.github.raw+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
    },
    cache: 'no-store',
  });
  if (!res.ok) throw new GithubError(res.status, `Reading ${FILE} failed: HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!isMasterFile(body)) throw new GithubError(500, `${FILE} has an unexpected shape`);
  return body;
}

const indexes = new WeakMap<MasterFile, Map<string, MasterEntry>>();

function indexOf(master: MasterFile): Map<string, MasterEntry> {
  let index = indexes.get(master);
  if (!index) {
    index = new Map(master.securities.map((s) => [s.symbol.toUpperCase(), s]));
    indexes.set(master, index);
  }
  return index;
}

/** The master-list entry of a ticker (case-insensitive; `BRK-B` also finds `BRK.B`). */
export function lookupMaster(master: MasterFile | null | undefined, ticker: string): MasterEntry | undefined {
  if (!master) return undefined;
  const index = indexOf(master);
  const t = ticker.trim().toUpperCase();
  return index.get(t) ?? index.get(t.replace(/-/g, '.'));
}
