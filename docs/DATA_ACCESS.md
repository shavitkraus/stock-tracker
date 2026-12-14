# Data access — raw tables, SQL console, backups

The Data area (`#/data`) gives direct access to everything the app stores, independent of the
business screens (spec §11). This note is for the owner: what is where, how the SQL console
differs from SQL Server, and what the app protects.

## Where the data lives

One SQLite database file in the browser's private storage (OPFS, folder `stock-tracker-v1`). It
belongs to this browser profile on this device. Moving data between devices is done with
**Back up** and **Restore** (Settings → Backup, or the Data area). There is no automatic sync.

"Download database" gives a real `.sqlite` file that opens in DB Browser for SQLite, DBeaver or
any SQLite client. It has the same tables and row counts as the app, except the GitHub token
(see below).

## Tables

| Table | What it holds | In the Data area |
|---|---|---|
| `accounts` | Accounts (name, trading platform, colour, active flag) | editable |
| `account_fees` | Default commissions per account: one row per `instrument` (`STOCK` / `OPTION`) × `currency` (`ILS` / `USD`) with `per_unit` (per share / per contract) and `minimum` (no fixed per-trade amount; `per_trade` was dropped by migration 005), both optional and ≥ 0, in the row's currency (**₪** for `ILS`, also for securities quoted in agorot). New trades in the forms get max(`minimum`, \|quantity\| × `per_unit`) | editable (same rules as the account form; amounts rounded to 2 dp, `per_unit` to 6 dp) |
| `securities` | Securities; `current_price` in the quote unit (**agorot** when `currency = 'ILA'`) | editable (price status columns are set by the app) |
| `transactions` | Every action: deposits, buys, sells, Stop Loss orders, conversions, account updates. `source_buy_id` (migration 006) links a `STOP_LOSS` created with "Buy with Stop Loss" to its `BUY`, so editing the BUY updates that order (orders from before the link: the single active unlinked Stop Loss of the same account and security is used, then linked) | editable (same validation as the form; "force" for repairs) |
| `options` | Option positions (open and close on one row; `quantity` negative for a sold option). Manual prices (migration 006, never fetched): `last_price` (USD per unit), `prev_price` (the price entered before it; the daily change is measured against it) and `last_price_at` (ISO time) | editable; a changed `last_price` moves the old one to `prev_price` (`prev_price` and `last_price_at` are set by the app) |
| `option_strategies` | Strategies; `catalog_key` set for the built-in catalogue. Own strategies also have `direction` (BULLISH / BEARISH), `summary` and `legs` (JSON array of `side`, `type`, `quantity`, `note`); `notes` are their execution notes | editable (catalogue rows cannot be renamed or deleted, and take no direction, summary or legs) |
| `watchlist`, `tasks` | Watchlist alerts and tasks | editable |
| `fx_rates` | USD/ILS rates by date and source | editable |
| `settings` | App settings, JSON values (text in double quotes, numbers, objects) | editable, except `github.token` |
| `import_batches` | One row per import, with its report | editable |
| `saved_queries` | SQL console saved queries | editable |
| `audit_log` | Every change: time, origin (`APP`, `DATA_AREA`, `SQL_CONSOLE`, `IMPORT`, `RESTORE`), table, row, before/after JSON | read-only |
| `holdings_cache`, `cash_cache` | Holdings and cash per account, computed by the app after every change | read-only (rebuilt automatically) |

Views (read-only, for convenience here and in external tools):

| View | Content |
|---|---|
| `v_transactions` | transactions with account name, security name, ticker and exchange |
| `v_holdings` | holdings with current price, market value and P/L in the money currency |
| `v_cash` | cash balances with account names |
| `v_open_orders` | active Stop Loss / Trailing Stop Loss orders |
| `v_open_tasks` | open tasks |
| `v_options` | options with account, underlying, strategy, total and realised P/L; for open options with a price also `market_value` (quantity × last × 100), `unrealised_pl` (market value − quantity × open price × 100) and `daily_pl` (quantity × (last − previous) × 100), in USD without commissions |

Money columns are stored rounded to 2 decimals, prices, quantities and rates to 6, so sums in SQL
match the screens. Dates are text `YYYY-MM-DD`; timestamps are ISO-8601 in UTC
(`2026-12-06T08:00:00.000Z`), so they sort and compare as text.

## SQL console

- **Read-only (default):** exactly one `SELECT`, `WITH … SELECT`, or a schema PRAGMA
  (`table_info`, `table_xinfo`, `index_list`, `index_info`, `index_xinfo`, `foreign_key_list`).
- **Write mode** (switch with a warning): also one `INSERT`, `UPDATE` or `DELETE` at a time.
  Before each write statement the app copies the database inside the browser (see "Automatic
  copies" below), runs the statement in a transaction, records it in `audit_log` with origin
  `SQL_CONSOLE`, and recomputes `holdings_cache` and `cash_cache`. If the statement fails or
  changes no row, the copy is deleted again and nothing is recorded.
- Always refused: more than one statement per run, `CREATE` / `DROP` / `ALTER`, `ATTACH`,
  `BEGIN` / `COMMIT` / `SAVEPOINT`, `VACUUM`, other PRAGMAs, writing to `audit_log` or
  `settings` (edit settings in the Data area), and reading anything but the app's own tables and
  views. The check is done by SQLite itself while compiling the statement (an authorizer), not by
  reading the text. A read-only statement never writes anything.
- Readable: the app's tables and views, `sqlite_schema` / `sqlite_master`, and the JSON functions
  `json_each` / `json_tree`. Every other built-in or virtual table is refused, in both modes:
  - `sqlite_dbpage` and `dbstat` show the raw pages of the database file, including bytes of
    deleted rows — they could reveal the GitHub token;
  - `bytecode`, `tables_used`, `sqlite_stmt`, `sqlite_temp_schema`, `sqlite_sequence`,
    `pragma_*` table-valued functions (use the PRAGMA statements listed above instead) and any
    attached / temp schema.
- `settings.value` always reads as NULL in the console (in every row), so the token can neither be
  shown nor transformed (`hex`, `substr`), compared (`WHERE value LIKE …`) or copied into another
  table. Use the Data area to see settings values.
- Results show up to 5,000 rows; the row count says when there were more.
- Writes in the console skip the business rules (e.g. a sale larger than the holding is not
  refused). Prefer the Data area's edit mode, which applies them, unless you are repairing data.

### SQLite vs. SQL Server (T-SQL)

| T-SQL | SQLite |
|---|---|
| `SELECT TOP 10 …` | `SELECT … LIMIT 10` (and `LIMIT 10 OFFSET 20`) |
| `'a' + 'b'` | `'a' \|\| 'b'` |
| `ISNULL(x, 0)` | `IFNULL(x, 0)` or `COALESCE(x, 0)` |
| `GETDATE()` | `datetime('now')` (UTC) or `date('now')` |
| `YEAR(d)`, `MONTH(d)`, `FORMAT(d, 'yyyy-MM')` | `strftime('%Y', d)`, `strftime('%m', d)`, `strftime('%Y-%m', d)` |
| `DATEADD(day, 7, d)` | `date(d, '+7 days')` |
| `DATEDIFF(day, a, b)` | `julianday(b) - julianday(a)` |
| `LEN(s)`, `SUBSTRING(s, 1, 3)`, `CHARINDEX('x', s)` | `length(s)`, `substr(s, 1, 3)`, `instr(s, 'x')` |
| `CAST(x AS DECIMAL(10,2))` | `ROUND(x, 2)` (numbers are REAL) |
| `IIF(c, a, b)` | `IIF(c, a, b)` or `CASE WHEN c THEN a ELSE b END` |
| `[column name]` | `"column name"` |
| `BIT` 1/0 | `INTEGER` 1/0 (e.g. `is_active = 1`) |
| `LIKE` (case depends on collation) | `LIKE` ignores case for Latin letters only |

Other points: text comparison is case-sensitive (`=`), add `COLLATE NOCASE` to ignore case;
there is no `DATETIME` type, dates are text as described above; integer division truncates
(`7 / 2 = 3`, write `7 / 2.0`).

### Saved queries

The console starts with: cash per account, holdings with value, transactions per month, realised
P/L by security (average cost; the Reports screen has the exact FIFO figures), commissions per
year. They are ordinary rows of `saved_queries`: edit or delete them freely; deleted starters do
not come back. Adding the starters is not recorded in `audit_log` (it is the app's content, not a
change of yours), so opening the console never makes a backup due; your later edits are recorded.

## The GitHub token

The token entered in Settings stays in the database on this device only. It is **never** shown or
written anywhere else:

- not in the downloaded `.sqlite` file or a backup (the row is removed and the copy is rebuilt, so
  no old value remains inside the file; as a last check the finished file is searched for the
  token and the export is stopped if it is found);
- not in the JSON or Excel exports;
- not in the Data area grid (shown as `••••••••`, not searchable, cannot be edited, deleted or
  duplicated there — use Settings);
- not in SQL console results (`settings.value` reads as NULL, raw-page tables are refused, and any
  cell containing the token is masked) and console writes cannot change or copy it;
- not in `audit_log` (the token setting and any value containing the token are masked).

The live database overwrites deleted data (`secure_delete`), and is rebuilt (`VACUUM`) after an app
upgrade, after the token is changed or removed in Settings, and at start-up whenever it has free
pages — so an old token does not linger in the file either.

Restoring a backup keeps the token currently in use (backups do not carry one; a token found in a
restored file is dropped, and a value containing it is masked).

## Backup and restore

- **Back up now** writes `stock-tracker-backup_<yyyy-MM-dd_HHmm>.sqlite` (optionally `.json`).
  The file records its own backup time; the app marks "last backup" only after the file was
  written (or handed to the browser's download), so a failed backup keeps the reminder.
- **Restore** accepts either file, checks that it is a Stock Tracker database, refuses one made by
  a newer version of the app, upgrades an older one, shows the number of records per table and
  asks for confirmation. The file is not used as it is: the app builds a fresh database with its
  own schema at the file's version, copies only the known tables and columns into it, then
  upgrades it — so extra triggers, views, tables or columns in a file never get in. The current
  database is copied first (snapshot "pre-restore"), then replaced; the restore is recorded in
  `audit_log` with origin `RESTORE`. If the replacement fails and even the previous database
  cannot be put back, the app asks you to reload the page (the "pre-restore" copy is kept).
- **Automatic copies** (before an app upgrade, before each SQL-console write, before a restore)
  can be restored the same way. 5 are kept; the newest "before restore" and "before app upgrade"
  copies are never pushed out by newer console copies.
