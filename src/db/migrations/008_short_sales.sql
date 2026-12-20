-- Short sales of securities (owner request, 2026-12-16).
--
-- is_short = 1 on a SELL lets it take the holding below zero: what is sold beyond the holding opens a
-- short position, and a later BUY closes it. Every other SELL still may not exceed the holding.

ALTER TABLE transactions ADD COLUMN is_short INTEGER NOT NULL DEFAULT 0 CHECK (is_short IN (0, 1));
