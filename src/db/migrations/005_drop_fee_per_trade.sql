-- Account default fees have no fixed per-trade amount, only minimum and per_unit (owner decision 2026-12-07).
ALTER TABLE account_fees DROP COLUMN per_trade;
