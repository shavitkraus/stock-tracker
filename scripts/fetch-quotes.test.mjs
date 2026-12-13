import { describe, expect, it } from 'vitest';
import {
  buildPartialQuotesFile,
  buildQuotesFile,
  createYahooProvider,
  fetchWithRetry,
  getFx,
  parseBoiPublicApi,
  parseBoiSdmxCsv,
  parseFrankfurter,
  parseSymbolList,
  parseYahooChart,
} from './fetch-quotes.mjs';

// Recorded on 2026-11-15 (trimmed to the fields the script reads).
const NVDA = {
  chart: {
    result: [
      {
        meta: {
          currency: 'USD',
          symbol: 'NVDA',
          exchangeName: 'NMS',
          instrumentType: 'EQUITY',
          regularMarketTime: 1794603601,
          regularMarketPrice: 162.85,
          longName: 'NVIDIA Corporation',
          shortName: 'NVIDIA Corporation',
        },
      },
    ],
    error: null,
  },
};
const TEVA_TA = {
  chart: {
    result: [
      {
        meta: {
          currency: 'ILA',
          symbol: 'TEVA.TA',
          exchangeName: 'TLV',
          instrumentType: 'EQUITY',
          regularMarketTime: 1794570491,
          regularMarketPrice: 14030.0,
          longName: 'Teva Pharmaceutical Industries Limited',
        },
      },
    ],
    error: null,
  },
};
const NOT_FOUND = {
  chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } },
};

const json = (status, body) => new Response(JSON.stringify(body), { status });
const noWait = () => Promise.resolve();

describe('parseYahooChart', () => {
  it('reads a US equity', () => {
    expect(parseYahooChart(200, NVDA)).toEqual({
      status: 'OK',
      price: 162.85,
      currency: 'USD',
      asOf: '2026-11-13T21:00:01.000Z',
      name: 'NVIDIA Corporation',
      exchange: 'NMS',
      instrumentType: 'EQUITY',
    });
  });

  it('keeps an ILA quote in agorot', () => {
    const q = parseYahooChart(200, TEVA_TA);
    expect(q).toMatchObject({ status: 'OK', price: 14030, currency: 'ILA', exchange: 'TLV' });
  });

  it('maps a missing symbol to NOT_FOUND', () => {
    expect(parseYahooChart(404, NOT_FOUND)).toEqual({
      status: 'NOT_FOUND',
      error: 'No data found, symbol may be delisted',
    });
  });

  it('maps other errors to FAILED', () => {
    expect(parseYahooChart(500, null)).toEqual({ status: 'FAILED', error: 'HTTP 500' });
  });
});

describe('fetchWithRetry', () => {
  it('retries on HTTP 429 and then succeeds', async () => {
    const replies = [json(429, {}), json(429, {}), json(200, NVDA)];
    const delays = [];
    const res = await fetchWithRetry('https://example.test', {
      fetchImpl: async () => replies.shift(),
      wait: async (ms) => void delays.push(ms),
    });
    expect(res.status).toBe(200);
    expect(delays).toEqual([1000, 2000]);
  });

  it('gives up after 3 retries and returns the last response', async () => {
    let calls = 0;
    const res = await fetchWithRetry('https://example.test', {
      fetchImpl: async () => (calls++, json(429, {})),
      wait: noWait,
    });
    expect(res.status).toBe(429);
    expect(calls).toBe(4);
  });
});

describe('FX parsers', () => {
  it('reads the Bank of Israel public API', () => {
    const body = {
      exchangeRates: [
        { key: 'GBP', currentExchangeRate: 4.2365, unit: 1, lastUpdate: '2026-11-13T10:19:11.6865664Z' },
        { key: 'USD', currentExchangeRate: 3.199, unit: 1, lastUpdate: '2026-11-13T10:19:11.6865664Z' },
      ],
    };
    expect(parseBoiPublicApi(body)).toEqual({ rate: 3.199, rateDate: '2026-11-13', source: 'BOI' });
  });

  it('reads the Bank of Israel SDMX CSV', () => {
    const csv =
      'SERIES_CODE,FREQ,BASE_CURRENCY,COUNTER_CURRENCY,UNIT_MEASURE,DATA_TYPE,DATA_SOURCE,TIME_COLLECT,CONF_STATUS,PUB_WEBSITE,UNIT_MULT,COMMENTS,TIME_PERIOD,OBS_VALUE,RELEASE_STATUS\n' +
      'RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-11-13,3.199,YP\n';
    expect(parseBoiSdmxCsv(csv)).toEqual({ rate: 3.199, rateDate: '2026-11-13', source: 'BOI' });
  });

  it('reads Frankfurter', () => {
    expect(parseFrankfurter([{ date: '2026-11-13', base: 'USD', quote: 'ILS', rate: 3.199 }])).toEqual({
      rate: 3.199,
      rateDate: '2026-11-13',
      source: 'FRANKFURTER_BOI',
    });
  });

  it('falls through to the next source when one fails', async () => {
    const fx = await getFx({
      wait: noWait,
      retries: 0,
      fetchImpl: async (url) =>
        url.includes('frankfurter')
          ? json(200, [{ date: '2026-11-13', base: 'USD', quote: 'ILS', rate: 3.199 }])
          : json(503, {}),
    });
    expect(fx).toEqual({ pair: 'USD/ILS', rate: 3.199, rateDate: '2026-11-13', source: 'FRANKFURTER_BOI', status: 'OK' });
  });
});

describe('buildQuotesFile', () => {
  const now = new Date('2026-11-15T07:17:42Z');
  const fx = { pair: 'USD/ILS', rate: 3.199, rateDate: '2026-11-13', source: 'BOI', status: 'OK' };
  const providerFor = (map) =>
    createYahooProvider({
      wait: noWait,
      retries: 0,
      fetchImpl: async (url) => {
        const symbol = decodeURIComponent(url.match(/chart\/([^?]+)/)[1]);
        const [status, body] = map[symbol] ?? [404, NOT_FOUND];
        return json(status, body);
      },
    });

  it('keeps the previous price as lastGood for a failed symbol', async () => {
    const previous = {
      quotes: { XXXX: { status: 'OK', price: 12.3, currency: 'USD', asOf: '2026-11-12T21:00:00.000Z' } },
    };
    const file = await buildQuotesFile({
      symbols: ['NVDA', 'TEVA.TA', 'XXXX'],
      previous,
      provider: providerFor({ NVDA: [200, NVDA], 'TEVA.TA': [200, TEVA_TA] }),
      fx,
      now,
      spacing: noWait,
    });
    expect(file.generatedAt).toBe('2026-11-15T07:17:42.000Z');
    expect(file.fx).toEqual(fx);
    expect(file.quotes.NVDA.status).toBe('OK');
    expect(file.quotes['TEVA.TA'].currency).toBe('ILA');
    expect(file.quotes.XXXX).toEqual({
      status: 'NOT_FOUND',
      error: 'No data found, symbol may be delisted',
      lastGood: { price: 12.3, currency: 'USD', asOf: '2026-11-12T21:00:00.000Z' },
    });
  });

  it('carries lastGood across repeated failures', async () => {
    const lastGood = { price: 12.3, currency: 'USD', asOf: '2026-11-12T21:00:00.000Z' };
    const file = await buildQuotesFile({
      symbols: ['NVDA', 'XXXX'],
      previous: { quotes: { XXXX: { status: 'FAILED', error: 'HTTP 500', lastGood } } },
      provider: providerFor({ NVDA: [200, NVDA], XXXX: [500, null] }),
      fx,
      now,
      spacing: noWait,
    });
    expect(file.quotes.XXXX).toEqual({ status: 'FAILED', error: 'HTTP 500', lastGood });
  });

  it('keeps the previous rate, marked FAILED, when no FX source answers', async () => {
    const file = await buildQuotesFile({
      symbols: ['NVDA'],
      previous: { fx, quotes: {} },
      provider: providerFor({ NVDA: [200, NVDA] }),
      fx: null,
      now,
      spacing: noWait,
    });
    expect(file.fx).toEqual({ ...fx, status: 'FAILED' });
  });

  it('returns null on a total outage so the existing file is not erased', async () => {
    const file = await buildQuotesFile({
      symbols: ['NVDA'],
      previous: { fx, quotes: { NVDA: { status: 'OK', price: 1, currency: 'USD', asOf: null } } },
      provider: providerFor({ NVDA: [503, null] }),
      fx: null,
      now,
      spacing: noWait,
    });
    expect(file).toBeNull();
  });
});

describe('single-security run (QUOTE_SYMBOLS)', () => {
  const now = new Date('2026-12-10T09:00:00Z');
  const fx = { pair: 'USD/ILS', rate: 3.199, rateDate: '2026-11-13', source: 'BOI', status: 'OK' };
  const previous = {
    schemaVersion: 1,
    generatedAt: '2026-12-10T08:17:00.000Z',
    fx,
    quotes: {
      NVDA: { status: 'OK', price: 150, currency: 'USD', asOf: '2026-12-09T21:00:00.000Z' },
      'TEVA.TA': { status: 'OK', price: 13000, currency: 'ILA', asOf: '2026-12-09T15:00:00.000Z' },
    },
  };
  const fetched = [];
  const provider = {
    async getQuote(symbol) {
      fetched.push(symbol);
      return parseYahooChart(200, symbol === 'TEVA.TA' ? TEVA_TA : NVDA);
    },
  };

  it('parses the input list', () => {
    expect(parseSymbolList(' TEVA.TA, ,NVDA,TEVA.TA ')).toEqual(['TEVA.TA', 'NVDA']);
    expect(parseSymbolList(undefined)).toEqual([]);
    expect(parseSymbolList('')).toEqual([]);
  });

  it('fetches only the requested symbol and keeps every other entry and the rate', async () => {
    fetched.length = 0;
    const file = await buildPartialQuotesFile({
      symbols: ['NVDA', 'TEVA.TA'],
      only: ['TEVA.TA'],
      previous,
      provider,
      now,
      spacing: noWait,
    });
    expect(fetched).toEqual(['TEVA.TA']);
    expect(file.generatedAt).toBe('2026-12-10T09:00:00.000Z');
    expect(file.partial).toEqual(['TEVA.TA']);
    expect(file.fx).toEqual(fx);
    expect(file.quotes.NVDA).toEqual(previous.quotes.NVDA);
    expect(file.quotes['TEVA.TA'].price).toBe(14030);
  });

  it('ignores symbols that are not in symbols.json', async () => {
    fetched.length = 0;
    const file = await buildPartialQuotesFile({ symbols: ['NVDA'], only: ['NOPE'], previous, provider, now, spacing: noWait });
    expect(file).toBeNull();
    expect(fetched).toEqual([]);
  });
});
