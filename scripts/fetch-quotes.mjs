// Fetches quotes for the symbols in symbols.json and the USD/ILS representative rate,
// and writes quotes.json (spec §6.2–6.3). No dependencies: Node built-ins only.
//
// Usage: node scripts/fetch-quotes.mjs <data-dir>
//        QUOTE_SYMBOLS="TEVA.TA" node scripts/fetch-quotes.mjs <data-dir>
//   With QUOTE_SYMBOLS (comma separated; the workflow's `symbols` input, sent by the app's
//   per-row "Update now") only those symbols are fetched; every other entry of quotes.json and
//   the rate are kept as they were. Symbols not in symbols.json are ignored.
//
// Response shapes were verified against live responses on 2026-11-15:
//   Yahoo  chart.result[0].meta: regularMarketPrice, currency, regularMarketTime (epoch s),
//          exchangeName (NMS, NYQ, PCX, ASE, TLV...), instrumentType, longName, shortName;
//          unknown symbol -> HTTP 404 with chart.error.code "Not Found".
//   BOI    PublicApi: { exchangeRates: [{ key: "USD", currentExchangeRate, unit, lastUpdate }] }
//   BOI    SDMX CSV: header row + one row, columns TIME_PERIOD and OBS_VALUE.
//   Frankfurter v2: [{ date, base: "USD", quote: "ILS", rate }]

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET with retries on HTTP 429 / 5xx and on network errors (exponential backoff).
 * Returns the last Response; throws only when every attempt failed at the network level.
 */
export async function fetchWithRetry(url, { fetchImpl = fetch, retries = 3, baseDelayMs = 1000, wait = sleep } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await wait(baseDelayMs * 2 ** (attempt - 1));
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json,text/csv,*/*' },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status !== 429 && res.status < 500) return res;
      lastError = new Error(`HTTP ${res.status}`);
      if (attempt === retries) return res;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------- quote provider

/** Turns a Yahoo chart response into a quotes.json entry (without lastGood). */
export function parseYahooChart(status, body) {
  const result = body?.chart?.result?.[0];
  const error = body?.chart?.error;
  if (status === 404 || error?.code === 'Not Found') {
    return { status: 'NOT_FOUND', error: error?.description ?? 'No data found' };
  }
  if (status !== 200 || !result?.meta) {
    return { status: 'FAILED', error: error?.description ?? `HTTP ${status}` };
  }
  const meta = result.meta;
  if (typeof meta.regularMarketPrice !== 'number' || !Number.isFinite(meta.regularMarketPrice)) {
    return { status: 'FAILED', error: 'Response has no regularMarketPrice' };
  }
  return {
    status: 'OK',
    price: meta.regularMarketPrice,
    currency: meta.currency ?? null,
    asOf:
      typeof meta.regularMarketTime === 'number'
        ? new Date(meta.regularMarketTime * 1000).toISOString()
        : null,
    name: meta.longName ?? meta.shortName ?? null,
    exchange: meta.exchangeName ?? null,
    instrumentType: meta.instrumentType ?? null,
  };
}

/** Provider interface: { getQuote(symbol) -> entry }. Another source can replace this one. */
export function createYahooProvider(options = {}) {
  return {
    async getQuote(symbol) {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
      try {
        const res = await fetchWithRetry(url, options);
        let body = null;
        try {
          body = await res.json();
        } catch {
          // non-JSON error page
        }
        return parseYahooChart(res.status, body);
      } catch (err) {
        return { status: 'FAILED', error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

// ---------------------------------------------------------------- FX (ILS per 1 USD)

export function parseBoiPublicApi(body) {
  const usd = body?.exchangeRates?.find((r) => r.key === 'USD');
  if (!usd || typeof usd.currentExchangeRate !== 'number') throw new Error('No USD entry');
  return {
    rate: usd.currentExchangeRate / (usd.unit || 1),
    rateDate: String(usd.lastUpdate).slice(0, 10),
    source: 'BOI',
  };
}

export function parseBoiSdmxCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error('Empty CSV');
  const header = lines[0].split(',');
  const last = lines[lines.length - 1].split(',');
  const rate = Number(last[header.indexOf('OBS_VALUE')]);
  const rateDate = last[header.indexOf('TIME_PERIOD')];
  if (!Number.isFinite(rate) || rate <= 0 || !rateDate) throw new Error('Bad CSV row');
  return { rate, rateDate, source: 'BOI' };
}

export function parseFrankfurter(body) {
  const row = Array.isArray(body) ? body.find((r) => r.base === 'USD' && r.quote === 'ILS') : null;
  if (!row || typeof row.rate !== 'number') throw new Error('No USD/ILS row');
  return { rate: row.rate, rateDate: row.date, source: 'FRANKFURTER_BOI' };
}

const FX_SOURCES = [
  {
    url: 'https://boi.org.il/PublicApi/GetExchangeRates?asJson=true',
    parse: async (res) => parseBoiPublicApi(await res.json()),
  },
  {
    url: 'https://edge.boi.org.il/FusionEdgeServer/sdmx/v2/data/dataflow/BOI.STATISTICS/EXR/1.0/RER_USD_ILS?lastNObservations=1&format=csv',
    parse: async (res) => parseBoiSdmxCsv(await res.text()),
  },
  {
    url: 'https://api.frankfurter.dev/v2/rates?base=USD&quotes=ILS&providers=boi',
    parse: async (res) => parseFrankfurter(await res.json()),
  },
];

/** Tries the sources in order; returns the fx block, or null when all failed. */
export async function getFx(options = {}) {
  for (const source of FX_SOURCES) {
    try {
      const res = await fetchWithRetry(source.url, options);
      if (!res.ok) continue;
      const fx = await source.parse(res);
      if (fx.rate > 0) return { pair: 'USD/ILS', ...fx, status: 'OK' };
    } catch {
      // try the next source
    }
  }
  return null;
}

// ---------------------------------------------------------------- file assembly

function lastGoodOf(previousEntry) {
  if (!previousEntry) return undefined;
  if (previousEntry.status === 'OK') {
    return { price: previousEntry.price, currency: previousEntry.currency, asOf: previousEntry.asOf };
  }
  return previousEntry.lastGood;
}

/**
 * Builds the next quotes.json. Returns null on a total outage (no quote and no rate),
 * so the caller leaves the existing file untouched.
 */
export async function buildQuotesFile({ symbols, previous, provider, fx, now = new Date(), spacing = () => sleep(300 + Math.random() * 200) }) {
  const quotes = {};
  let okCount = 0;
  for (let i = 0; i < symbols.length; i++) {
    const symbol = symbols[i];
    if (i > 0) await spacing();
    const entry = await provider.getQuote(symbol);
    if (entry.status === 'OK') {
      okCount++;
    } else {
      const lastGood = lastGoodOf(previous?.quotes?.[symbol]);
      if (lastGood) entry.lastGood = lastGood;
    }
    quotes[symbol] = entry;
  }

  if (okCount === 0 && !fx && (symbols.length > 0 || !previous)) return null;

  const fxBlock =
    fx ??
    (previous?.fx
      ? { ...previous.fx, status: 'FAILED' }
      : { pair: 'USD/ILS', rate: null, rateDate: null, source: null, status: 'FAILED' });

  return { schemaVersion: 1, generatedAt: now.toISOString(), fx: fxBlock, quotes };
}

/** "A, B,,C" -> ['A', 'B', 'C'] (unique, trimmed). */
export function parseSymbolList(text) {
  return [...new Set(String(text ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
}

/**
 * The next quotes.json after a run limited to `only` (a subset of `symbols`): those symbols are
 * fetched again, every other entry and the fx block are copied from `previous`. Records the
 * fetched symbols in `partial`. Returns null when none of `only` is a current symbol.
 */
export async function buildPartialQuotesFile({ symbols, only, previous, provider, fx = null, now = new Date(), spacing = () => sleep(300 + Math.random() * 200) }) {
  const wanted = new Set(only);
  const fetchList = symbols.filter((s) => wanted.has(s));
  if (fetchList.length === 0) return null;
  const fresh = await buildQuotesFile({ symbols: fetchList, previous, provider, fx: fx ?? previous?.fx ?? null, now, spacing });
  const fetched = fresh?.quotes ?? {};
  const quotes = {};
  for (const symbol of symbols) {
    const entry = fetched[symbol] ?? previous?.quotes?.[symbol];
    if (entry) quotes[symbol] = entry;
  }
  const fxBlock = fx ?? previous?.fx ?? { pair: 'USD/ILS', rate: null, rateDate: null, source: null, status: 'FAILED' };
  return { schemaVersion: 1, generatedAt: now.toISOString(), fx: fxBlock, quotes, partial: fetchList };
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  const dataDir = process.argv[2] ?? '.';
  const symbolsFile = await readJson(path.join(dataDir, 'symbols.json'));
  const symbols = [...new Set((symbolsFile?.symbols ?? []).filter((s) => typeof s === 'string' && s.trim()))];
  const quotesPath = path.join(dataDir, 'quotes.json');
  const previous = await readJson(quotesPath);
  const only = parseSymbolList(process.env.QUOTE_SYMBOLS);

  if (only.length > 0) {
    // One security's "Update now": the rate is fetched only when there is none to keep.
    const fx = previous?.fx ? null : await getFx();
    const next = await buildPartialQuotesFile({ symbols, only, previous, provider: createYahooProvider(), fx });
    if (!next) {
      console.log(`None of ${only.join(', ')} is in symbols.json. quotes.json left unchanged.`);
      return;
    }
    await writeFile(quotesPath, JSON.stringify(next, null, 2) + '\n');
    for (const symbol of next.partial) console.log(`  ${symbol}: ${next.quotes[symbol].status} ${next.quotes[symbol].error ?? ''}`);
    return;
  }

  const fx = await getFx();
  const next = await buildQuotesFile({ symbols, previous, provider: createYahooProvider(), fx });
  if (!next) {
    console.error('Total outage: no quote and no rate were fetched. quotes.json left unchanged.');
    process.exit(1);
  }
  await writeFile(quotesPath, JSON.stringify(next, null, 2) + '\n');

  const failed = Object.entries(next.quotes).filter(([, q]) => q.status !== 'OK');
  console.log(`Symbols: ${symbols.length}, failed: ${failed.length}, fx: ${next.fx.status} (${next.fx.source ?? '-'})`);
  for (const [symbol, q] of failed) console.log(`  ${symbol}: ${q.status} ${q.error ?? ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
