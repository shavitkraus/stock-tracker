-- Initial schema (spec §4, plus options and strategies from SPEC_ADDENDUM §D).
-- Money columns are rounded to 2 dp, prices / quantities / FX rates to 6 dp on write.

CREATE TABLE accounts (
  id               INTEGER PRIMARY KEY,
  name             TEXT NOT NULL UNIQUE,
  trading_platform TEXT,
  color            TEXT NOT NULL DEFAULT '#3b82f6',
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  notes            TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE securities (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  ticker        TEXT NOT NULL,
  exchange      TEXT NOT NULL CHECK (exchange IN ('TASE','NYSE','NASDAQ','NYSE_ARCA','NYSE_AMERICAN','OTHER')),
  is_custom     INTEGER NOT NULL DEFAULT 0 CHECK (is_custom IN (0, 1)),
  quote_symbol  TEXT,
  currency      TEXT NOT NULL CHECK (currency IN ('USD','ILS','ILA')),
  security_type TEXT NOT NULL CHECK (security_type IN ('STOCK','ETF','BOND','FUND','OTHER')),
  industry      TEXT,
  reference_no  TEXT,
  current_price REAL,
  price_updated_at TEXT,
  price_source  TEXT CHECK (price_source IN ('AUTO','MANUAL')),
  price_status  TEXT NOT NULL DEFAULT 'NEVER' CHECK (price_status IN ('OK','FAILED','NEVER')),
  price_error   TEXT,
  notes         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (ticker, exchange),
  CHECK (is_custom = 0 OR quote_symbol IS NULL)
);

CREATE TABLE import_batches (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  file_name TEXT,
  imported_at TEXT NOT NULL,
  rows_total INTEGER, rows_imported INTEGER, rows_skipped INTEGER,
  report_json TEXT
);

CREATE TABLE transactions (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  trade_date    TEXT NOT NULL,
  trade_time    TEXT,
  type          TEXT NOT NULL CHECK (type IN ('DEPOSIT','WITHDRAWAL','BUY','SELL','DIVIDEND','TAX','FEE',
                                             'FX_CONVERSION','STOP_LOSS','TRAILING_STOP_LOSS','ACCOUNT_RESET')),
  security_id   INTEGER REFERENCES securities(id) ON DELETE RESTRICT,
  quantity      REAL,
  price         REAL,
  currency      TEXT CHECK (currency IN ('USD','ILS')),
  commission    REAL NOT NULL DEFAULT 0,
  other_fee     REAL NOT NULL DEFAULT 0,
  amount        REAL,
  fx_from_currency TEXT CHECK (fx_from_currency IN ('USD','ILS')),
  fx_to_currency   TEXT CHECK (fx_to_currency IN ('USD','ILS')),
  fx_from_amount REAL, fx_to_amount REAL,
  fx_rate_ils_per_usd REAL,
  order_expiry_date TEXT,
  order_status  TEXT CHECK (order_status IN ('ACTIVE','EXECUTED','CANCELLED')),
  tsl_ref_price REAL,
  tsl_step_type TEXT CHECK (tsl_step_type IN ('PERCENT','AMOUNT')),
  tsl_step_value REAL,
  is_opening    INTEGER NOT NULL DEFAULT 0 CHECK (is_opening IN (0, 1)),
  order_is_manual INTEGER NOT NULL DEFAULT 0 CHECK (order_is_manual IN (0, 1)),
  origin_order_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
  source_hash   TEXT,
  reset_cash_ils REAL, reset_cash_usd REAL,
  notes         TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_tx_account_date ON transactions(account_id, trade_date, trade_time, id);
CREATE INDEX ix_tx_security ON transactions(security_id);
CREATE INDEX ix_tx_source_hash ON transactions(source_hash) WHERE source_hash IS NOT NULL;
CREATE INDEX ix_tx_origin_order ON transactions(origin_order_id) WHERE origin_order_id IS NOT NULL;

CREATE TABLE watchlist (
  id INTEGER PRIMARY KEY,
  security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE RESTRICT,
  added_date TEXT NOT NULL,
  alert_price REAL,
  alert_direction TEXT CHECK (alert_direction IN ('ABOVE','BELOW')),
  notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY,
  security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE RESTRICT,
  account_id  INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  due_date TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','DONE','CANCELLED')),
  done_at TEXT, done_note TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_tasks_security ON tasks(security_id);

CREATE TABLE option_strategies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- One row per option position: the opening trade and, once closed or expired, its closing trade.
-- quantity is signed: positive = bought, negative = sold. Contract multiplier is 100; money is USD.
CREATE TABLE options (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  underlying_security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE RESTRICT,
  option_type TEXT NOT NULL CHECK (option_type IN ('CALL','PUT')),
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  expiry_date TEXT NOT NULL,
  strike REAL NOT NULL CHECK (strike > 0),
  delta REAL NOT NULL,
  iv REAL NOT NULL,
  quantity REAL NOT NULL,
  open_date TEXT NOT NULL,
  open_time TEXT,
  open_price REAL NOT NULL CHECK (open_price >= 0),
  open_commission REAL NOT NULL DEFAULT 0,
  close_date TEXT,
  close_time TEXT,
  close_price REAL CHECK (close_price >= 0),
  close_commission REAL NOT NULL DEFAULT 0,
  close_reason TEXT CHECK (close_reason IN ('CLOSED','EXPIRED')),
  strategy_id INTEGER REFERENCES option_strategies(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK ((side = 'BUY' AND quantity > 0) OR (side = 'SELL' AND quantity < 0)),
  CHECK ((close_price IS NULL) = (close_date IS NULL) AND (close_price IS NULL) = (close_reason IS NULL))
);
CREATE INDEX ix_options_account ON options(account_id, open_date);
CREATE INDEX ix_options_underlying ON options(underlying_security_id);

CREATE TABLE fx_rates (
  id INTEGER PRIMARY KEY,
  rate_date TEXT NOT NULL,
  rate REAL NOT NULL CHECK (rate > 0),
  source TEXT NOT NULL CHECK (source IN ('BOI','FRANKFURTER_BOI','MANUAL')),
  fetched_at TEXT NOT NULL,
  UNIQUE (rate_date, source)
);

-- IF NOT EXISTS: databases created by the M0 spike already have this table (same shape).
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE saved_queries (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, sql TEXT NOT NULL, created_at TEXT NOT NULL);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('APP','DATA_AREA','SQL_CONSOLE','IMPORT','RESTORE')),
  table_name TEXT NOT NULL,
  row_id INTEGER,
  action TEXT NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE','BULK')),
  before_json TEXT,
  after_json TEXT
);
CREATE INDEX ix_audit_table ON audit_log(table_name, row_id);

-- Derived caches: never the source of truth; rebuilt by the app after every affecting write.
CREATE TABLE holdings_cache (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  quantity REAL NOT NULL,
  avg_cost REAL NOT NULL,          -- per unit, quote unit, 6 dp
  purchase_cost REAL NOT NULL,     -- avg cost × quantity in money, computed exactly then rounded to 2 dp
  first_entry_date TEXT,
  PRIMARY KEY (account_id, security_id)
);
CREATE TABLE cash_cache (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  currency TEXT NOT NULL CHECK (currency IN ('USD','ILS')),
  balance REAL NOT NULL,
  PRIMARY KEY (account_id, currency)
);

-- Convenience views for the Data area and external SQLite tools.
CREATE VIEW v_transactions AS
SELECT t.*, a.name AS account_name, s.name AS security_name, s.ticker, s.exchange
FROM transactions t
JOIN accounts a ON a.id = t.account_id
LEFT JOIN securities s ON s.id = t.security_id;

CREATE VIEW v_holdings AS
SELECT h.account_id, a.name AS account_name, h.security_id, s.name AS security_name, s.ticker, s.exchange,
       s.currency AS quote_unit,
       CASE s.currency WHEN 'USD' THEN 'USD' ELSE 'ILS' END AS money_currency,
       h.quantity, h.avg_cost, h.first_entry_date, s.current_price, s.price_updated_at,
       h.purchase_cost,
       ROUND(h.quantity * s.current_price * CASE s.currency WHEN 'ILA' THEN 0.01 ELSE 1 END, 2) AS market_value,
       ROUND(ROUND(h.quantity * s.current_price * CASE s.currency WHEN 'ILA' THEN 0.01 ELSE 1 END, 2) - h.purchase_cost, 2) AS profit_loss,
       CASE WHEN h.avg_cost > 0 THEN ROUND((s.current_price - h.avg_cost) / h.avg_cost * 100, 2) END AS profit_loss_pct
FROM holdings_cache h
JOIN accounts a ON a.id = h.account_id
JOIN securities s ON s.id = h.security_id;

CREATE VIEW v_cash AS
SELECT c.account_id, a.name AS account_name, a.is_active, c.currency, c.balance
FROM cash_cache c
JOIN accounts a ON a.id = c.account_id;

CREATE VIEW v_open_orders AS
SELECT t.id, t.account_id, a.name AS account_name, t.security_id, s.name AS security_name, s.ticker,
       t.type, t.quantity, t.price AS stop_price, t.order_expiry_date, t.order_is_manual,
       t.tsl_ref_price, t.tsl_step_type, t.tsl_step_value, t.notes
FROM transactions t
JOIN accounts a ON a.id = t.account_id
JOIN securities s ON s.id = t.security_id
WHERE t.type IN ('STOP_LOSS','TRAILING_STOP_LOSS') AND t.order_status = 'ACTIVE';

CREATE VIEW v_open_tasks AS
SELECT k.id, k.due_date, k.description, k.security_id, s.name AS security_name, s.ticker,
       k.account_id, a.name AS account_name
FROM tasks k
JOIN securities s ON s.id = k.security_id
LEFT JOIN accounts a ON a.id = k.account_id
WHERE k.status = 'OPEN';

CREATE VIEW v_options AS
SELECT o.*, a.name AS account_name, s.ticker AS underlying_ticker, s.name AS underlying_name,
       g.name AS strategy_name,
       ROUND(o.quantity * o.open_price * 100, 2) AS open_total,
       CASE WHEN o.close_price IS NOT NULL
            THEN ROUND(o.quantity * (o.close_price - o.open_price) * 100 - o.open_commission - o.close_commission, 2)
       END AS realised_pl
FROM options o
JOIN accounts a ON a.id = o.account_id
JOIN securities s ON s.id = o.underlying_security_id
LEFT JOIN option_strategies g ON g.id = o.strategy_id;
