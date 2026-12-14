-- Details of the owner's own option strategies (owner request, 2026-12-14).
--
-- direction: BULLISH or BEARISH (null = not set). summary: a short explanation. legs: JSON array of
-- {"side":"BUY|SELL","type":"CALL|PUT","quantity":n,"note":text|null}, written and checked by
-- src/services/options.ts. The existing notes column holds the notes on executing the strategy.
-- Built-in strategies keep all three null: their texts and legs come from the catalogue.

ALTER TABLE option_strategies ADD COLUMN direction TEXT CHECK (direction IS NULL OR direction IN ('BULLISH', 'BEARISH'));
ALTER TABLE option_strategies ADD COLUMN summary TEXT;
ALTER TABLE option_strategies ADD COLUMN legs TEXT CHECK (legs IS NULL OR json_valid(legs));
