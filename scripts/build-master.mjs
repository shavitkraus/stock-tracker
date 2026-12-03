// Builds securities-master.json: the US listings of the Nasdaq Trader symbol directory
// (spec §6.5). No dependencies: Node built-ins only.
//
// Usage: node scripts/build-master.mjs <data-dir>
//
// Sources (pipe-separated, header row, last line "File Creation Time: …"):
//   nasdaqlisted.txt  Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares
//   otherlisted.txt   ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol
//
// Exchange codes of otherlisted.txt: A = NYSE American, N = NYSE, P = NYSE Arca, Z = Cboe BZX,
// V = IEX. Only A, N and P are kept: the app accepts no other US exchange (spec §4, §6.5:
// "exchanges outside the allowed set are rejected"), so a Cboe / IEX listing could not be stored
// anyway. Skipped rows are counted in the console output, not written.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchWithRetry } from './fetch-quotes.mjs';

export const NASDAQ_LISTED_URL = 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt';
export const OTHER_LISTED_URL = 'https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt';

/** otherlisted.txt exchange code → app exchange. Codes not listed here are skipped. */
export const OTHER_EXCHANGES = { A: 'NYSE_AMERICAN', N: 'NYSE', P: 'NYSE_ARCA' };

/** Below this many securities the download is treated as broken and the file is left alone. */
export const MIN_COUNT = 1000;

/** Splits a pipe file into header-keyed records; drops blank lines and the creation-time footer. */
export function parsePipeFile(text) {
  const lines = String(text)
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '' && !/^File Creation Time:/i.test(l));
  if (lines.length === 0) return [];
  const header = lines[0].split('|').map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split('|');
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

/** nasdaqlisted.txt → [{ symbol, name, exchange: 'NASDAQ', etf }], test issues excluded. */
export function parseNasdaqListed(text) {
  const out = [];
  for (const r of parsePipeFile(text)) {
    const symbol = r['Symbol'];
    if (!symbol || r['Test Issue'] === 'Y') continue;
    out.push({ symbol, name: r['Security Name'] ?? '', exchange: 'NASDAQ', etf: r['ETF'] === 'Y' });
  }
  return out;
}

/**
 * otherlisted.txt → [{ symbol, name, exchange, etf }], test issues excluded.
 * Returns the skipped exchange codes as well, for the log.
 */
export function parseOtherListed(text) {
  const securities = [];
  const skipped = {};
  for (const r of parsePipeFile(text)) {
    const symbol = r['ACT Symbol'];
    if (!symbol || r['Test Issue'] === 'Y') continue;
    const code = r['Exchange'];
    const exchange = OTHER_EXCHANGES[code];
    if (!exchange) {
      skipped[code] = (skipped[code] ?? 0) + 1;
      continue;
    }
    securities.push({ symbol, name: r['Security Name'] ?? '', exchange, etf: r['ETF'] === 'Y' });
  }
  return { securities, skipped };
}

/** Merges both lists (first occurrence of a symbol wins) and sorts by symbol. */
export function buildMaster({ nasdaqText, otherText, now = new Date() }) {
  const seen = new Set();
  const securities = [];
  const other = parseOtherListed(otherText);
  for (const s of [...parseNasdaqListed(nasdaqText), ...other.securities]) {
    if (seen.has(s.symbol)) continue;
    seen.add(s.symbol);
    securities.push(s);
  }
  securities.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
  return {
    file: { schemaVersion: 1, generatedAt: now.toISOString(), count: securities.length, securities },
    skipped: other.skipped,
  };
}

/** True when the security lists are equal (generatedAt ignored), so nothing needs committing. */
export function sameSecurities(a, b) {
  return JSON.stringify(a?.securities ?? null) === JSON.stringify(b?.securities ?? null);
}

async function download(url) {
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const dataDir = process.argv[2] ?? '.';
  const outPath = path.join(dataDir, 'securities-master.json');
  const [nasdaqText, otherText] = [await download(NASDAQ_LISTED_URL), await download(OTHER_LISTED_URL)];
  const { file, skipped } = buildMaster({ nasdaqText, otherText });
  if (file.count < MIN_COUNT) {
    console.error(`Only ${file.count} securities parsed; securities-master.json left unchanged.`);
    process.exit(1);
  }
  let previous = null;
  try {
    previous = JSON.parse(await readFile(outPath, 'utf8'));
  } catch {
    // first run
  }
  if (sameSecurities(previous, file)) {
    console.log(`No change (${file.count} securities).`);
    return;
  }
  await writeFile(outPath, JSON.stringify(file) + '\n');
  console.log(`Securities: ${file.count}. Skipped exchange codes: ${JSON.stringify(skipped)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
