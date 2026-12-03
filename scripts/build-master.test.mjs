import { describe, expect, it } from 'vitest';
import { buildMaster, parseNasdaqListed, parseOtherListed, parsePipeFile, sameSecurities } from './build-master.mjs';

// Synthetic lines in the exact layout of the Nasdaq Trader files.
const NASDAQ = [
  'Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares',
  'AAPL|Apple Inc. - Common Stock|Q|N|N|100|N|N',
  'QQQ|Invesco QQQ Trust, Series 1|G|N|N|100|Y|N',
  'ZXZZT|NASDAQ TEST STOCK|G|Y|N|100|N|N',
  'File Creation Time: 1203202608:31|||||||',
  '',
].join('\r\n');

const OTHER = [
  'ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol',
  'IWM|iShares Russell 2000 ETF|P|IWM|Y|100|N|IWM',
  'HPQ|HP Inc. Common Stock|N|HPQ|N|100|N|HPQ',
  'BTG|B2Gold Corp Common shares|A|BTG|N|100|N|BTG',
  'CBOE1|Some Cboe ETF|Z|CBOE1|Y|100|N|CBOE1',
  'IEXX|Some IEX stock|V|IEXX|N|100|N|IEXX',
  'NTEST|NYSE TEST|N|NTEST|N|100|Y|NTEST',
  'AAPL|Duplicate listing|N|AAPL|N|100|N|AAPL',
  'File Creation Time: 1203202608:31|||||||',
].join('\n');

describe('parsePipeFile', () => {
  it('drops the footer and blank lines, keys by header', () => {
    const rows = parsePipeFile(NASDAQ);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ Symbol: 'AAPL', ETF: 'N' });
  });
});

describe('parseNasdaqListed', () => {
  it('maps to NASDAQ, reads the ETF flag and excludes test issues', () => {
    expect(parseNasdaqListed(NASDAQ)).toEqual([
      { symbol: 'AAPL', name: 'Apple Inc. - Common Stock', exchange: 'NASDAQ', etf: false },
      { symbol: 'QQQ', name: 'Invesco QQQ Trust, Series 1', exchange: 'NASDAQ', etf: true },
    ]);
  });
});

describe('parseOtherListed', () => {
  it('maps A / N / P and skips other exchange codes and test issues', () => {
    const { securities, skipped } = parseOtherListed(OTHER);
    expect(securities.map((s) => [s.symbol, s.exchange, s.etf])).toEqual([
      ['IWM', 'NYSE_ARCA', true],
      ['HPQ', 'NYSE', false],
      ['BTG', 'NYSE_AMERICAN', false],
      ['AAPL', 'NYSE', false],
    ]);
    expect(skipped).toEqual({ Z: 1, V: 1 });
  });
});

describe('buildMaster', () => {
  it('merges, de-duplicates (Nasdaq first) and sorts', () => {
    const now = new Date('2026-12-03T08:00:00Z');
    const { file } = buildMaster({ nasdaqText: NASDAQ, otherText: OTHER, now });
    expect(file.schemaVersion).toBe(1);
    expect(file.generatedAt).toBe('2026-12-03T08:00:00.000Z');
    expect(file.count).toBe(5);
    expect(file.securities.map((s) => s.symbol)).toEqual(['AAPL', 'BTG', 'HPQ', 'IWM', 'QQQ']);
    expect(file.securities[0].exchange).toBe('NASDAQ');
  });

  it('compares lists without the timestamp', () => {
    const a = buildMaster({ nasdaqText: NASDAQ, otherText: OTHER, now: new Date('2026-01-01') }).file;
    const b = buildMaster({ nasdaqText: NASDAQ, otherText: OTHER, now: new Date('2026-02-01') }).file;
    expect(sameSecurities(a, b)).toBe(true);
    expect(sameSecurities(null, b)).toBe(false);
  });
});
