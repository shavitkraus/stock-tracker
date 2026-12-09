-- Default commissions per account (owner request, 2026-12-07). Up to four fee sets per account:
-- instrument (STOCK / OPTION) × money currency (ILS / USD). Amounts are in the set's currency
-- (₪ for ILS, also for securities quoted in agorot — the same unit as transactions.commission);
-- every part is optional. The forms fill a new trade's commission with
-- max(minimum, |quantity| × per_unit), rounded to 2 dp (src/domain/fees.ts).
-- minimum is money (2 dp), per_unit up to 6 dp, rounded by the app on write.
-- per_trade below is no longer used: 005_drop_fee_per_trade.sql removes it (owner decision
-- 2026-12-07). The CREATE TABLE stays as first shipped, since some databases already ran it.
-- A surrogate id (like every other app table) lets the Data area address and edit single rows;
-- (account_id, instrument, currency) is unique.

CREATE TABLE account_fees (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instrument TEXT NOT NULL CHECK (instrument IN ('STOCK','OPTION')),
  currency   TEXT NOT NULL CHECK (currency IN ('ILS','USD')),
  per_trade  REAL CHECK (per_trade IS NULL OR per_trade >= 0),
  per_unit   REAL CHECK (per_unit IS NULL OR per_unit >= 0),
  minimum    REAL CHECK (minimum IS NULL OR minimum >= 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (account_id, instrument, currency)
);
