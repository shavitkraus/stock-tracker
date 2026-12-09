-- Manual option prices and the Buy → Stop Loss link (owner request, 2026-12-09).
--
-- options: option prices are entered by hand only (no automatic fetch). last_price is the latest
-- price per share in USD, prev_price the one entered before it (the daily change is measured
-- against it) and last_price_at the ISO time last_price was set. Setting a new price moves the old
-- last_price into prev_price (src/services/options.ts, setOptionLastPrice). Writes go through the
-- app's audited helpers like every other column, so audit_log records them.
--
-- transactions: source_buy_id links a STOP_LOSS created together with a BUY ("Buy with Stop Loss")
-- to that BUY, so editing the BUY updates its order instead of adding another one. Null for every
-- other row and for orders created before this migration.

ALTER TABLE options ADD COLUMN last_price REAL CHECK (last_price IS NULL OR last_price >= 0);
ALTER TABLE options ADD COLUMN prev_price REAL CHECK (prev_price IS NULL OR prev_price >= 0);
ALTER TABLE options ADD COLUMN last_price_at TEXT;

ALTER TABLE transactions ADD COLUMN source_buy_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL;
CREATE INDEX ix_tx_source_buy ON transactions(source_buy_id) WHERE source_buy_id IS NOT NULL;

-- v_options gains the broker-style figures of open options (null without a price).
DROP VIEW v_options;
CREATE VIEW v_options AS
SELECT o.*, a.name AS account_name, s.ticker AS underlying_ticker, s.name AS underlying_name,
       g.name AS strategy_name,
       ROUND(o.quantity * o.open_price * 100, 2) AS open_total,
       CASE WHEN o.close_price IS NOT NULL
            THEN ROUND(o.quantity * (o.close_price - o.open_price) * 100 - o.open_commission - o.close_commission, 2)
       END AS realised_pl,
       CASE WHEN o.close_price IS NULL AND o.last_price IS NOT NULL
            THEN ROUND(o.quantity * o.last_price * 100, 2)
       END AS market_value,
       CASE WHEN o.close_price IS NULL AND o.last_price IS NOT NULL
            THEN ROUND(o.quantity * (o.last_price - o.open_price) * 100, 2)
       END AS unrealised_pl,
       CASE WHEN o.close_price IS NULL AND o.last_price IS NOT NULL AND o.prev_price IS NOT NULL
            THEN ROUND(o.quantity * (o.last_price - o.prev_price) * 100, 2)
       END AS daily_pl
FROM options o
JOIN accounts a ON a.id = o.account_id
JOIN securities s ON s.id = o.underlying_security_id
LEFT JOIN option_strategies g ON g.id = o.strategy_id;
