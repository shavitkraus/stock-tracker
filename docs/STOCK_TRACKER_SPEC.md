# Stock Portfolio Tracker — Build Specification for Claude Code

Version 1.1 · 2026-11-15 · Source: owner's Hebrew requirements log (original prompt plus dated change requests, 25/10/2025 – 08/07/2026), the sample securities workbook "קובץ מניות לטעינה", and a transactions export from the existing system (`transactions_2026-11-15_1.csv`).

This document is the single source of truth for building the system. The end result must be a **complete, working, deployed application**, not a prototype. Where this spec corrects or interprets the Hebrew source, it says so explicitly (see §19); follow this spec, not the literal source.

---

## 0. Working agreement (read first)

1. **Never run a command on the owner's computer without explicit approval.** Before each shell command (or batch of closely related commands), state what it does and wait for a yes.
2. **Never install anything without approval.** This includes `npm install`, global tools, browsers for Playwright, VS Code extensions and OS packages. Before the first install, present the full dependency list from §3 with a one-line reason for each and get approval for the list. Any later addition needs a new approval.
3. Do not create the GitHub repository, push, enable Pages, or create tokens yourself. Prepare everything and give the owner a short checklist (§17).
4. Work milestone by milestone (§18). At the end of each milestone stop, show what works, list what was verified and how, and wait for the owner's go-ahead.
5. Use subagents where it helps: one to implement, a separate one to review the domain engine against §8 and §20, and one for an end-to-end pass before each milestone hand-off.
6. If something in this spec turns out to be technically impossible or contradictory, stop and ask. Do not silently substitute a different design. The pre-approved fallbacks are listed where they apply.
7. The owner is an experienced SQL Server / T-SQL professional and reads Hebrew and English. Explanations can be technical. Talk to the owner in Hebrew unless asked otherwise; code, identifiers, comments and commit messages are in English.

---

## 1. Product summary

A personal, single-user tracker for securities portfolios held in several brokerage accounts ("account" = "portfolio" = תיק). It records every action (buy, sell, deposit, withdrawal, dividend, tax, fee, currency conversion, stop-loss orders, cash reset), derives holdings and cash per account in ILS and USD, pulls current prices and the USD/ILS representative rate automatically, and provides portfolio, dashboard, stop-loss, watchlist, task and report screens, Excel import/export, and a separate **Data area** with full access to the raw tables.

Scope limits:
- Securities traded on the **Tel Aviv Stock Exchange** or on **US exchanges in New York** (NYSE, Nasdaq, NYSE Arca, NYSE American) only.
- Exception: **custom securities** (`is_custom = 1`, exchange `OTHER`) for things the owner tracks by hand, such as the option strategies in the existing data ("Covered Call", "Cash Secures put"). They have no automatic price, are never sent to the quotes workflow, and may carry zero or negative prices.
- Currencies: **ILS** and **USD** for money; **ILA** (agorot, 1/100 ILS, labelled "ILS Penny") as a quote unit for TASE securities.
- One user. No server-side user accounts.

---

## 2. Decisions already made by the owner

| Topic | Decision |
|---|---|
| Hosting | **GitHub Pages** (static site only) |
| Data storage | **In the browser only**. No backend database, no cloud sync |
| Users | Single user |
| Price fetching | **Scheduled GitHub Actions workflow** publishes a quotes file that the app reads |
| Cost method | **Weighted (moving) average** on portfolio screens; **FIFO lot matching** in the buy/sell pairs report |
| Import | The two attached files **must** be importable exactly as they are: the securities workbook (§12.1) and the existing system's transactions CSV export (§12.2) |
| Raw data | A **separate** set of data screens with full access to all raw data (§11) |

Assumptions made where the owner did not answer (confirm at M0; each is cheap to change):
- A1. UI is **bilingual Hebrew (RTL, default) and English (LTR)** with a language switch. Transaction type names follow the UI language: English names in English, and in Hebrew the labels the existing system uses (קניית נייר ערך, מכירת נייר ערך, הפקדת כסף, משיכת כסף, קבלת דיבידנד, תשלום מס, עמלה, המרת מטבע, הוראת Stop Loss, Trailing Stop Loss, עדכון חשבון). Stored values are the English codes of §4.
- A2. Raw data screens allow **view, filter, export, and (behind an explicit "Edit mode" switch) add/edit/delete**, plus a SQL console. Every change made there is written to an audit log.
- A3. The site repository is **public** (GitHub Free serves Pages only from public repositories). Source code and the list of tracked ticker symbols are therefore public; quantities, amounts, accounts and all other data never leave the browser.

---

## 3. Architecture

### 3.1 Overview

```
┌──────────────────────────── Browser (PWA) ────────────────────────────┐
│ React UI (screens §9, Data area §11)                                   │
│   │                                                                    │
│ Application services (use cases, validation)                           │
│   │                                                                    │
│ Domain engine (pure TypeScript: cash, holdings, FIFO, FX)  ← unit tests│
│   │                                                                    │
│ Repository layer ── Web Worker ── SQLite (WASM) persisted in OPFS      │
│   │                                                                    │
│ Integrations: quotes reader · GitHub API client · FX fallback · Excel  │
└───────────────┬───────────────────────────────────────┬───────────────┘
                │ read quotes.json                      │ write symbols.json,
                │ (data branch, raw.githubusercontent)  │ trigger workflow (token)
┌───────────────┴───────────────────────────────────────┴───────────────┐
│ GitHub repository                                                      │
│  main branch: app source, workflows  → GitHub Pages deployment         │
│  data branch: symbols.json, quotes.json (written hourly by workflow)   │
│  Workflow "quotes": Yahoo chart endpoint + Bank of Israel rate         │
└───────────────────────────────────────────────────────────────────────┘
```

### 3.2 Stack (propose exact versions for approval; use current stable releases and commit the lockfile)

- **Build:** Vite, TypeScript (strict), React, React Router with **HashRouter** (avoids the GitHub Pages 404 problem).
- **UI:** Tailwind CSS using logical properties (`ms-*`, `me-*`, `start`, `end`) so RTL/LTR flip correctly; Radix UI primitives (dialog, popover, select, tabs); **TanStack Table** for all grids (sorting, filtering, column order, column visibility, paging); Recharts for charts; lucide icons.
- **State:** TanStack Query over the repository layer (query keys per table; invalidate on write); Zustand for UI state (global account filter, language).
- **i18n:** i18next + react-i18next, resources `he.json` and `en.json`. No hard-coded user-visible strings.
- **Database:** the official `@sqlite.org/sqlite-wasm` build with the **`opfs-sahpool` VFS**, running in a dedicated Web Worker. This VFS does not need COOP/COEP headers, which GitHub Pages cannot send. Pre-approved fallback if the M0 spike fails on Chrome desktop or Chrome Android: **sql.js** with the whole database file saved to IndexedDB after each committed write (debounced 300 ms, flushed on `visibilitychange`). The repository interface must hide which engine is used.
- **Numbers:** decimal.js for all money and quantity arithmetic in the domain engine. Never use binary floating point for sums.
- **Validation:** Zod schemas shared by forms, imports and the Data area.
- **Excel:** SheetJS installed from the official tarball `https://cdn.sheetjs.com/` (the `xlsx` package on the npm registry is outdated and flagged vulnerable; do not use it). `fflate` for reading raw workbook XML (§12.1).
- **Dates:** date-fns. Business dates are stored as `YYYY-MM-DD` strings; timestamps as ISO-8601 UTC. Display format `dd/MM/yyyy` and `dd/MM/yyyy HH:mm` in the Asia/Jerusalem zone.
- **PWA:** vite-plugin-pwa (app shell precache, installable on Android). `base`, manifest `start_url` and `scope` must all be `/<repo>/`.
- **Tests:** Vitest (domain engine and repositories, the latter against in-memory SQLite), Playwright (end-to-end, desktop and a Pixel-class mobile viewport, both languages).
- **Workflow scripts:** Node, no dependencies (built-in `fetch`).

### 3.3 Repository layout

```
/src
  /domain        pure functions: cash.ts, holdings.ts, fifo.ts, fx.ts, orders.ts, expr.ts, types.ts
  /db            worker.ts, client.ts, migrations/NNN_*.sql, repositories/*.ts
  /services      transactions.ts, accounts.ts, securities.ts, quotes.ts, github.ts, backup.ts, import/*.ts, export/*.ts
  /ui            components/, screens/, data-area/, i18n/
/scripts         fetch-quotes.mjs, build-master.mjs
/.github/workflows  deploy.yml, quotes.yml, master.yml
/fixtures        sample workbook, test data
/docs            USER_GUIDE.he.md, SETUP.md, DATA_ACCESS.md
```

Rule: `/domain` imports nothing from React, the database or the network. Every number shown on any screen comes from `/domain`.

### 3.4 Single-instance guard

`opfs-sahpool` allows one connection. Use the Web Locks API (`navigator.locks.request('stock-tracker-db', …)`) to detect a second tab; the second tab shows "The app is already open in another tab" with a "Use here" button (which asks the first tab over a BroadcastChannel to close its connection).

---

## 4. Data model

SQLite schema, created through numbered migrations (`PRAGMA user_version`). `PRAGMA foreign_keys = ON`. All tables have `created_at` and `updated_at` (ISO UTC). Monetary and quantity columns are `REAL` rounded on write (money 2 dp, prices 6 dp, quantities 6 dp, FX rates 6 dp) so that the owner's ad-hoc SQL can aggregate them directly; exact arithmetic happens in the domain engine.

```sql
CREATE TABLE accounts (
  id               INTEGER PRIMARY KEY,
  name             TEXT NOT NULL UNIQUE,
  trading_platform TEXT,                         -- "סביבת מסחר": broker / trading environment
  color            TEXT NOT NULL DEFAULT '#3b82f6',
  is_active        INTEGER NOT NULL DEFAULT 1,
  notes            TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE securities (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  ticker        TEXT NOT NULL,                   -- as the user knows it, e.g. NVDA, TEVA
  exchange      TEXT NOT NULL CHECK (exchange IN ('TASE','NYSE','NASDAQ','NYSE_ARCA','NYSE_AMERICAN','OTHER')),
  is_custom     INTEGER NOT NULL DEFAULT 0,      -- 1 = hand-tracked instrument (exchange OTHER), manual price only
  quote_symbol  TEXT,                            -- symbol used by the quotes workflow, e.g. NVDA, TEVA.TA; NULL for custom
  currency      TEXT NOT NULL CHECK (currency IN ('USD','ILS','ILA')),  -- quote unit; ILA = agorot
  security_type TEXT NOT NULL CHECK (security_type IN ('STOCK','ETF','BOND','FUND','OTHER')),
  industry      TEXT,
  reference_no  TEXT,                            -- exchange security number (מספר נייר בבורסה)
  current_price REAL,                            -- in quote unit (agorot when currency = ILA)
  price_updated_at TEXT,                         -- set on every successful manual or automatic update
  price_source  TEXT CHECK (price_source IN ('AUTO','MANUAL')),
  price_status  TEXT NOT NULL DEFAULT 'NEVER' CHECK (price_status IN ('OK','FAILED','NEVER')),
  price_error   TEXT,
  notes         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (ticker, exchange)
);

CREATE TABLE transactions (
  id            INTEGER PRIMARY KEY,             -- also the tie-breaker for same-day ordering
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  trade_date    TEXT NOT NULL,                   -- YYYY-MM-DD
  trade_time    TEXT,                            -- HH:mm, optional (present in imported history)
  type          TEXT NOT NULL CHECK (type IN ('DEPOSIT','WITHDRAWAL','BUY','SELL','DIVIDEND','TAX','FEE',
                                             'FX_CONVERSION','STOP_LOSS','TRAILING_STOP_LOSS','ACCOUNT_RESET')),
  security_id   INTEGER REFERENCES securities(id) ON DELETE RESTRICT,
  quantity      REAL,
  price         REAL,                            -- per unit, in the security's quote unit
  currency      TEXT CHECK (currency IN ('USD','ILS')),   -- money currency of this action
  commission    REAL NOT NULL DEFAULT 0,
  other_fee     REAL NOT NULL DEFAULT 0,
  amount        REAL,                            -- cash types: the amount (positive); BUY/SELL: gross = qty × price in money currency (positive, fees excluded). Signed cash effect and totals with fees are always derived, never stored
  -- FX_CONVERSION
  fx_from_currency TEXT, fx_to_currency TEXT,
  fx_from_amount REAL, fx_to_amount REAL,
  fx_rate_ils_per_usd REAL,
  -- STOP_LOSS / TRAILING_STOP_LOSS
  order_expiry_date TEXT,
  order_status  TEXT CHECK (order_status IN ('ACTIVE','EXECUTED','CANCELLED')),
  tsl_ref_price REAL, tsl_step_type TEXT CHECK (tsl_step_type IN ('PERCENT','AMOUNT')), tsl_step_value REAL,
  is_opening    INTEGER NOT NULL DEFAULT 0,      -- BUY only: opening position from before the recorded history; no cash effect
  order_is_manual INTEGER NOT NULL DEFAULT 0,    -- 1 = stop is watched by hand (not placed with the broker); shown with a hand icon
  origin_order_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,  -- on a SELL created by executing an order
  source_hash   TEXT,                            -- hash of the raw imported row, for import de-duplication
  -- ACCOUNT_RESET
  reset_cash_ils REAL, reset_cash_usd REAL,
  notes         TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_tx_account_date ON transactions(account_id, trade_date, trade_time, id);
CREATE INDEX ix_tx_security ON transactions(security_id);

CREATE TABLE watchlist (
  id INTEGER PRIMARY KEY,
  security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE RESTRICT,
  added_date TEXT NOT NULL,                      -- date the alert was entered
  alert_price REAL,                              -- in the security's quote unit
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

CREATE TABLE fx_rates (
  id INTEGER PRIMARY KEY,
  rate_date TEXT NOT NULL,                       -- publication date of the rate
  rate REAL NOT NULL,                            -- ILS per 1 USD
  source TEXT NOT NULL CHECK (source IN ('BOI','FRANKFURTER_BOI','MANUAL')),
  fetched_at TEXT NOT NULL,
  UNIQUE (rate_date, source)
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE import_batches (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, file_name TEXT, imported_at TEXT NOT NULL,
                             rows_total INTEGER, rows_imported INTEGER, rows_skipped INTEGER, report_json TEXT);
CREATE TABLE saved_queries (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, sql TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('APP','DATA_AREA','SQL_CONSOLE','IMPORT','RESTORE')),
  table_name TEXT NOT NULL, row_id INTEGER, action TEXT NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE','BULK')),
  before_json TEXT, after_json TEXT
);

-- Derived caches. Never the source of truth; rebuilt by the app after every write that affects them
-- and on demand ("Rebuild derived data"). They exist so raw SQL and exports see the same numbers as the screens.
CREATE TABLE holdings_cache (account_id INTEGER NOT NULL, security_id INTEGER NOT NULL,
  quantity REAL NOT NULL, avg_cost REAL NOT NULL, first_entry_date TEXT, PRIMARY KEY (account_id, security_id));
CREATE TABLE cash_cache (account_id INTEGER NOT NULL, currency TEXT NOT NULL, balance REAL NOT NULL,
  PRIMARY KEY (account_id, currency));
```

Also create read-only SQL views for convenience in the Data area and in external tools: `v_transactions` (transactions joined to account and security names), `v_holdings` (holdings_cache joined to account, security, current price, value and P/L in money currency), `v_cash` (cash_cache with account names), `v_open_orders`, `v_open_tasks`.

Type-specific column rules (enforced by Zod in the service layer and re-checked in the Data area):

| Type | Required | Must be empty |
|---|---|---|
| DEPOSIT, WITHDRAWAL, TAX, FEE | account, date, currency, amount > 0 | quantity, price, fx_*, order_* |
| DIVIDEND | as above; security optional | quantity, price |
| BUY, SELL | account, date, security, quantity > 0, price > 0 (any sign, or empty = 0, for custom securities), currency | fx_*, order_* |
| FX_CONVERSION | account, date, from/to currency (different), from amount > 0, rate > 0, to amount | security, quantity, price |
| STOP_LOSS | account, security, quantity > 0, price (= stop price) > 0, expiry date, order_status | fx_* |
| TRAILING_STOP_LOSS | as STOP_LOSS plus tsl_ref_price, tsl_step_type, tsl_step_value; `price` holds the computed trigger | fx_* |
| ACCOUNT_RESET | account, date, time, reset_cash_ils, reset_cash_usd | everything else |

`settings` keys (JSON values): `ui.language`, `ui.accountFilter` (`"ALL"` or account id), `ui.columns.<screen>` (order, visibility, sort), `ui.filters.<screen>`, `tx.lastCommission`, `quotes.pollMinutes` (default 60; how often the app re-reads `quotes.json` — the workflow itself fetches hourly, and its frequency is changed in `quotes.yml`), `ui.pageSize` (default 15), `fx.manualOverride` (`{rate, setAt}`), `github.owner`, `github.repo`, `github.token`, `backup.lastAt`, `backup.reminderDays` (default 7).

---

## 5. Currency and price units

- Money exists only in **ILS** and **USD**. Each transaction carries its own money currency; the account has no currency.
- A security's `currency` is its **quote unit**. For BUY, SELL and orders the transaction's money currency is derived from the security and is read-only in the form: `USD → USD`, `ILS → ILS`, `ILA → ILS`.
- **ILA (shown as "ILS Penny" / "אגורות")**: `current_price` and transaction `price` are stored exactly as quoted, in agorot. Conversion to money: `ILS = agorot / 100`. One helper `toMoney(price, quoteUnit)` in `/domain` and one `<PriceDisplay>` component are the only places that convert. On every screen prices of ILA securities are **displayed in ILS** (two to four decimals) with the agorot value in a tooltip. In the transaction form the price input for an ILA security is in agorot and is labelled so; the computed total is shown in ILS.
- For non-security cash actions the currency defaults to **USD**.

### 5.1 USD/ILS rate

- The rate is always expressed and displayed as **ILS per 1 USD**, formatted `1$ = 3.64 ₪`, and labelled **"שער דולר שקל" / "USD/ILS rate"**.
- Sources in order: (1) `fx` block of `quotes.json`, fetched by the workflow from the **Bank of Israel representative rate**; (2) direct browser call to `https://api.frankfurter.dev/v2/providers/boi/rates` (publishes the Bank of Israel rate with open CORS; verify the exact response shape at M0); (3) the most recent row in `fx_rates`.
- The rate is refreshed whenever the app opens and at every quotes poll. Each new rate is stored in `fx_rates`.
- **Manual override:** an edit button next to the rate on My Portfolio and Dashboard sets `fx.manualOverride`. It is used until an automatic rate with a `fetched_at` later than the override's `setAt` arrives, then it is cleared. While active, the rate shows a "manual" badge.
- Every screen that converts shows the rate it used and its date.

---

## 6. Prices and reference data

### 6.1 Why a workflow

A static page cannot call Yahoo Finance from the browser (no CORS, cookie requirements), and no free keyed API was found that covers TASE. A scheduled GitHub Actions workflow therefore fetches server-side and publishes a JSON file.

### 6.2 Files on the `data` branch

`symbols.json` — written by the app, read by the workflow:
```json
{ "schemaVersion": 1, "updatedAt": "2026-11-15T07:01:00Z", "symbols": ["NVDA", "MSTR", "GRNY", "TEVA.TA"] }
```
It contains the `quote_symbol` of every non-custom security in the `securities` table. Nothing else.

`quotes.json` — written by the workflow, read by the app:
```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-15T07:17:42Z",
  "fx": { "pair": "USD/ILS", "rate": 3.6412, "rateDate": "2026-11-13", "source": "BOI", "status": "OK" },
  "quotes": {
    "NVDA":    { "status": "OK", "price": 179.83, "currency": "USD", "asOf": "2026-11-14T21:00:02Z",
                 "name": "NVIDIA Corporation", "exchange": "NMS", "instrumentType": "EQUITY" },
    "TEVA.TA": { "status": "OK", "price": 6120, "currency": "ILA", "asOf": "…" },
    "XXXX":    { "status": "NOT_FOUND", "error": "No data found", "lastGood": { "price": 12.3, "asOf": "…" } }
  }
}
```

### 6.3 Workflow `quotes.yml`

- Triggers: `schedule: cron: '17 * * * *'` (hourly, off the top of the hour to reduce GitHub scheduling delays) and `workflow_dispatch`.
- Permissions: `contents: write`. Checks out the `data` branch, runs `scripts/fetch-quotes.mjs`, commits `quotes.json` only when it changed.
- For each symbol call `https://query1.finance.yahoo.com/v8/finance/chart/{SYMBOL}?interval=1d&range=1d` and read `chart.result[0].meta` (`regularMarketPrice`, `currency`, `regularMarketTime`, `exchangeName`, `instrumentType`, names). Send a normal browser User-Agent. Sequential requests with 300–500 ms spacing; on HTTP 429 or 5xx retry up to 3 times with exponential backoff. **Verify the field names against a live response during M0**; they are documented by the community, not by Yahoo.
- A symbol that fails keeps its previous entry under `lastGood` and gets `status` `FAILED` or `NOT_FOUND`. A total outage must never erase the file.
- FX: try the Bank of Israel endpoints in order — `https://boi.org.il/PublicApi/GetExchangeRates?asJson=true` (take the USD entry), then the SDMX series API on `edge.boi.org.il` (series `RER_USD_ILS`, CSV, last observation), then Frankfurter's BOI provider. Record which one answered in `fx.source`. Confirm real URLs and field names at M0 and hard-code the ones that work.
- Put the fetch logic behind a small provider interface (`getQuote(symbol)`), so a different source can be added later without touching the app.
- Known platform behaviour to document in `docs/SETUP.md`: GitHub may delay scheduled runs by several minutes, and it disables scheduled workflows in public repositories after 60 days without repository activity. The app must detect stale data (see 6.4) and tell the owner how to re-enable the workflow.

### 6.4 App side

- Read `https://raw.githubusercontent.com/<owner>/<repo>/data/quotes.json` with a cache-busting query parameter. If that fails, read the same file through the GitHub Contents API. (Confirm at M0 that the raw host answers with `Access-Control-Allow-Origin: *` from the Pages origin.)
- Poll on app start, then every `quotes.pollMinutes`, and when the tab becomes visible after more than 10 minutes.
- Applying quotes: for each security match `quote_symbol`. On `OK`: normalise units (quote `ILA` vs security `ILS` → divide by 100 and vice versa; any other currency mismatch → treat as failed with a clear message), set `current_price`, `price_updated_at` = now, `price_source = 'AUTO'`, `price_status = 'OK'`. On failure: leave the price, set `price_status = 'FAILED'` and `price_error`. A failed security is painted **red** in Securities Management and carries a warning icon wherever its price is shown.
- A manual price edit sets `price_source = 'MANUAL'` and `price_updated_at` = now.
- Header indicator: "Prices updated dd/MM HH:mm". Turns amber when `generatedAt` is older than 3 hours, red when older than 24 hours, with a link to the troubleshooting section.
- **Symbol list sync:** whenever the set of `quote_symbol` values changes, the app writes `symbols.json` to the `data` branch through the GitHub Contents API (PUT with the current blob `sha`).
- **"Update now"** (per security and global): if a token is configured, call `POST /repos/{owner}/{repo}/actions/workflows/quotes.yml/dispatches`, show progress, poll `quotes.json` every 10 s until `generatedAt` changes (timeout 4 minutes), then apply. Without a token, just re-read the file.
- **GitHub token:** a fine-grained personal access token limited to this one repository with *Contents: read and write* and *Actions: read and write*. Entered in Settings, stored in `settings`, shown masked, **never** included in backups, exports, the Data area grid or the SQL console results (mask the value). Without a token the app still works: Settings shows the JSON the owner should paste into `symbols.json` and a link to GitHub's edit page for that file.
- Yahoo symbol rule: US securities → the ticker; TASE securities → ticker + `.TA`. `quote_symbol` is editable in the security form for exceptions.

### 6.5 Securities master list (assists "Add security")

- Workflow `master.yml` (weekly + manual) runs `scripts/build-master.mjs` and writes `securities-master.json` to the `data` branch: US listings from the Nasdaq Trader symbol directory files (`nasdaqlisted.txt`, `otherlisted.txt`: symbol, name, exchange, ETF flag; exclude test issues). These files have no industry.
- TASE listings: no verified free machine-readable list was found. At M0 investigate the TASE Data Hub "Securities – Basic" product (requires an API key, which would be stored as an Actions secret). If it is not available for free, TASE securities are added by ticker and validated on demand as below; do not scrape the TASE website.
- **On-demand validation (works for both markets):** when the owner adds a security, the app adds the symbol to `symbols.json`, triggers the workflow and, when the quote arrives, fills name, exchange, type and currency from the quote metadata and shows them for confirmation. If the symbol comes back `NOT_FOUND`, the form says so; the owner may still save it as a manually priced security. Exchanges outside the allowed set are rejected.
- Industry and reference number are entered by the owner or come from the import file.

---

## 7. Global behaviour

1. **Global account filter.** A selector in the header: "All accounts" (default) or one account. The choice applies to every screen, survives navigation and restarts (`ui.accountFilter`), and is the initial value of any per-screen account filter. Inactive accounts are listed last and greyed.
2. **Delete confirmation.** Every delete, anywhere, asks "Are you sure?" and deletes only after confirmation. Cascading deletes state what else will be removed (deleting an account lists the number of transactions and tasks that go with it).
3. **Tables.** Every table sorts by clicking a column header (text alphabetically, numbers numerically, dates chronologically; second click reverses). Sort, filters, column order and visibility are remembered per screen in `settings`. Every table can be exported to Excel exactly as currently filtered and sorted (all pages).
   - **Paging:** every business table is split into pages of about 15 rows (`ui.pageSize`), with the page count and previous/next/jump controls **above** the table. Totals rows always cover all filtered rows, not just the page. (The Data area uses the same pager with a selectable page size of 15/50/200.)
   - **Date filters** always default to the range from one month back until today, with a one-click "all dates" option; a remembered filter takes precedence.
4. **Responsive layout.** All screens must reflow correctly on window resize and orientation change and be fully usable on an Android phone (360 px wide): tables scroll horizontally inside their container with a sticky first column, dialogs become full-screen sheets, nothing is clipped. (The previous system cut screens off after a resize; this is a release blocker.)
5. **Navigation after save.** Closing or saving a form returns to the screen it was opened from, not to the Dashboard.
6. **Number formats.** Money: thousands separators, 2 decimals, currency symbol (₪, $). Negative money is **red with a minus sign**. Quantities: up to 6 decimals, trailing zeros trimmed. Percentages: 2 decimals.
7. **Security pickers.** Wherever a security is chosen (transaction, task, watchlist, order), one combobox searches by **name or ticker** as the user types, shows `TICKER — Name`, and choosing by either fills the other. Options come from the `securities` table, sorted alphabetically.
8. **Single-user storage warnings.** On first run call `navigator.storage.persist()` and show the result in Settings. Show a persistent reminder banner when the last backup is older than `backup.reminderDays`.
9. **Reminders.** On app open and every 15 minutes while open, check tasks whose due date has arrived, stop orders within 5 days of expiry, stop orders whose trigger has been reached, and watchlist alerts that have been reached. Show a badge on the relevant menu items and a notification centre (bell icon). If the owner grants permission, also raise a browser notification while the app is open. State plainly in the user guide that a static app cannot notify while it is closed.
10. **Quick actions menu.** A "+" button available on every screen (floating on mobile) with: Add transaction, Add security, Add task, Update prices (§9.11).

---

## 8. Calculation rules (domain engine)

All functions are pure, take arrays of transactions/securities/rates, and return decimal results. Transactions are processed per account in **chronological order**, defined as `(trade_date, trade_time, id)` with a missing time sorting after any time on the same date.

### 8.1 Cash per account and currency

Start from zero, or from the latest `ACCOUNT_RESET` (by `(trade_date, trade_time, id)`): balances become `reset_cash_ils` / `reset_cash_usd`, and only transactions that come **after** that reset in `(trade_date, trade_time, id)` order are applied.

| Type | Effect on cash (in the transaction's money currency) |
|---|---|
| DEPOSIT | + amount |
| WITHDRAWAL | − amount |
| DIVIDEND | + amount |
| TAX | − amount |
| FEE | − amount |
| BUY | − (quantity × toMoney(price) + commission + other_fee) |
| BUY with `is_opening = 1` | none (quantity and cost basis only) |
| SELL | + (quantity × toMoney(price) − commission − other_fee) |
| FX_CONVERSION | − fx_from_amount in the from-currency; + fx_to_amount in the to-currency |
| STOP_LOSS, TRAILING_STOP_LOSS | none |

Cash may go negative; it is then displayed in red with a minus sign and a warning is shown when saving the transaction, but saving is allowed.

A manual adjustment of cash is done only through **Account Update** (ACCOUNT_RESET, §9.9), never by editing a stored balance.

### 8.2 Holdings per account and security

- Quantity = Σ BUY − Σ SELL. A holding exists only while quantity > 0; a security with quantity 0 appears on no holdings screen, chart or count.
- **Average cost (moving weighted average), in quote unit:** on BUY `avg = (qty_before × avg_before + qty × price) / (qty_before + qty)`; on SELL the average does not change; when quantity reaches 0 the average resets and the next BUY starts a new position. Commissions are not part of the average (the source defines purchase cost as price × quantity).
- First entry date = date of the BUY that opened the current position.
- **Integrity:** the running quantity may never become negative at any point in time. This is checked when adding a SELL, and also when adding, editing or deleting **any** BUY/SELL (for example deleting an early BUY that a later SELL depends on is refused with an explanatory message). When editing an existing SELL, that transaction's own quantity is excluded from the "available" figure — the previous system wrongly blocked editing a sale with "לא ניתן למכור/להגדיר Stop Loss למניה שאינה בתיק".

### 8.3 Per-holding figures

| Field | Formula |
|---|---|
| Purchase cost | avg cost × quantity |
| Market value | current price × quantity |
| Profit/Loss (money) | (current price − avg cost) × quantity |
| Profit/Loss % | (current price − avg cost) / avg cost × 100 |
| % of portfolio | market value ÷ total market value of holdings in the selected scope, both converted to one currency |

Values are in the security's money currency; totals are shown in **both ILS and USD** using the effective rate (§5.1).

### 8.4 Totals

- Holdings value, total cost, total P/L: sum per currency, then converted both ways.
- Cash total: ILS balance and USD balance separately, plus a combined figure in each currency.
- Portfolio value = holdings value + cash.
- "All accounts" means all **active** accounts. An inactive account contributes to totals only when it is selected explicitly.
- "% of portfolio" uses holdings value only (cash excluded) as the denominator.
- Account "total in USD" (Account Management) = USD cash + ILS cash ÷ rate. (Cash only, as the source defines it. Show holdings value in a separate column.)
- The cash and totals shown on **Dashboard** and **My Portfolio** come from the same function and must be identical for the same account selection. They depend on the account filter and **not** on the security search box.

### 8.5 Currency conversion

Inputs: from-currency, from-amount, rate. The rate input is always **ILS per 1 USD** (default: the current effective rate). Selecting the from-currency automatically sets the to-currency to the other one.
- ILS → USD: `to = from ÷ rate`; the read-only "conversion factor" field shows `1 ÷ rate` (rate 3.2 → 0.3125).
- USD → ILS: `to = from × rate`; the factor field shows `rate`.
- The owner may instead type the **to-amount** actually received; the rate and factor are then recomputed from the two amounts (rate stored to 6 decimals).
- `to` is rounded to 2 decimals and stored; cash uses the stored `fx_from_amount` and `fx_to_amount`, never a recomputation.

### 8.6 Stop Loss and Trailing Stop Loss

- An order is a planned sale: account, security, quantity (≤ quantity held), stop price, expiry date, notes. It changes neither holdings nor cash.
- Derived status for display: `ACTIVE`; `EXPIRING` when expiry is within 5 days (row painted red); `EXPIRED` when expiry has passed; `TRIGGERED` when current price ≤ stop price (highlighted).
- Each order has a **manual / automatic** checkbox (`order_is_manual`): automatic = placed with the broker, manual = the owner watches it. Manual orders show a small **hand icon** on the Stop Loss screen and in the Transactions log.
- Default expiry date for a new order: **one month ahead**.
- **Execute:** inserts a new SELL at the stop price for the order's quantity with `origin_order_id` pointing to the order, and sets the order to `EXECUTED`. The confirmation dialog is titled simply "Confirm" (not "Confirm deletion"), asks for the **sale date** (default today) and applies it as the SELL's `trade_date`. Normal SELL validation and cash/holdings effects apply.
- **Editing the type** of an order to SELL in the transaction form has the same effect.
- **No orphan orders (applies to every SELL: form, portfolio row action, order execution, import):** after a SELL, if the position is closed, all other ACTIVE orders for that account+security become `CANCELLED`; if a position remains and an order's quantity exceeds it, the order's quantity is reduced to the remaining quantity (the form tells the owner; imports do it silently and report it). Cancelled orders stay in the table for history rather than being physically deleted.
- No task is created automatically for an order's expiry.
- **Trailing Stop Loss:** inputs reference price, step type (percent or amount) and step value. Trigger = `ref × (1 − pct/100)` or `ref − amount` (example: 600 with 8 % → 552). The form shows the step and the computed trigger. After each successful price update (automatic or manual) of a non-custom security, if the current price is higher than the stored reference, `tsl_ref_price` and the trigger (`price`) on the order row are updated in place (not audited individually); the reference never moves down. Nothing is executed automatically.

### 8.7 FIFO lot matching (reports only)

Per account and security, each SELL consumes the oldest remaining BUY lots. Each match yields: buy date, buy price, sell date, sell price, matched quantity, cost, proceeds, realised P/L (money, in the security's money currency) and P/L %. Commissions of the buy and sell are allocated pro rata by quantity and shown in separate columns; "net P/L" subtracts them. Unmatched lot remainders are open lots, valued at the current price.

### 8.8 Duplicate detection

A transaction is a probable duplicate of an existing one when account, date, type, security and quantity are equal (for cash types: account, date, type, currency and amount); when both have a time, the times must also be equal. Manual entry warns and lets the owner continue. Imports first compare `source_hash` (hash of the normalised raw row plus its occurrence index among identical rows in the file): a row whose hash already exists is skipped as already imported, whatever the owner later changed on it; rows without a hash match fall back to the rule above and are marked and skipped by default.

### 8.9 Amount expressions

In DEPOSIT and WITHDRAWAL the amount field accepts arithmetic (`18+100` → `118`; `+ − * /`, parentheses, decimals). Implement a small parser in `/domain/expr.ts`; do not use `eval` or `Function`. The result replaces the text on blur or Enter; invalid input shows an inline error.

---

## 9. Screens

Menu order: Dashboard · My Portfolio · Transactions · Stop Loss · Watchlist · Tasks · Reports · Securities · Accounts · Data · Settings. Hebrew labels: לוח בקרה · התיק שלי · לוג פעילות · Stop Loss · מניות במעקב · משימות · דוחות · ניהול מניות · ניהול חשבונות · נתונים · הגדרות.

### 9.1 Dashboard (לוח בקרה)

- Account selector (the global filter): all accounts or one.
- Cards: portfolio value in **ILS** and in **USD**; holdings value; cash ILS; cash USD; total unrealised P/L (money and %); the USD/ILS rate used with its date and the edit button.
- Allocation chart (donut) of holdings by market value, labelled by **ticker**, not by name.
- Cash by account table (account colour, name, ILS, USD), negative in red.
- Short lists: tasks due, orders expiring within 5 days or triggered, watchlist alerts reached.

### 9.2 My Portfolio (התיק שלי)

- Filters: account (global), free-text search on name/ticker. Only holdings with quantity > 0.
- Columns: account (with colour chip), name, ticker, currency, exchange, type, industry, reference no., first entry date, quantity, average buy price, purchase cost, current price (with update time and failure icon), market value, P/L, P/L %, % of portfolio, Stop Loss expiry, Stop Loss price (from the active order with the nearest expiry; a badge shows the count when there are several).
- Totals row: purchase cost, market value, P/L and P/L %, in ILS and USD.
- Header strip: cash ILS, cash USD, combined totals, and "שער דולר שקל: 1$ = X.XX ₪" with the edit button (§5.1).
- Row actions: **Sell** — opens the transaction form as SELL for that account and security with the full quantity. On save the order rule of §8.6 applies, and if the position is closed all OPEN tasks for that account+security become CANCELLED (tasks with no account are left alone); the save dialog states what will be cancelled. Other actions: Buy more, Add Stop Loss, Add task, open security.
- Sort on every column; Excel export including the reference number and totals.

### 9.3 Transactions (לוג פעילות)

- Columns: date, account, type, security name, ticker, quantity, price, currency, commission, other fee, cash effect (derived, signed, including fees), order expiry/status where relevant, notes.
- Filters: date range, account, type, ticker, security name, quantity (min/max), price (min/max). Filters, including the account, persist when leaving and returning.
- Default order: newest first.
- Actions: Add, Edit, Delete (with confirmation), Excel export. Orders (STOP_LOSS, TRAILING_STOP_LOSS) appear here too, visually distinct, with the hand icon when manual. Any field of any transaction (price, commission, date…) can be edited, subject to §8.2.

### 9.4 Add / Edit Transaction (form)

Field order and behaviour:
1. **Account** — list of active accounts sorted by name in **descending** order; preselected from the global filter. Choosing an account moves focus to the date.
2. **Date** — default today. **Time** — optional, default now.
3. **Type** — Deposit, Withdrawal, Buy, Sell, Dividend, Tax, Fee, Currency Conversion, Stop Loss, Trailing Stop Loss (localised per A1). (Account Update is started from Account Management.) The form shows only the fields relevant to the chosen type.
4. **Security** (Buy, Sell, Dividend, orders) — the standard picker (§7.7).
   - **Sell / orders:** only securities held in the chosen account, alphabetical; next to the ticker show **average price** and **available quantity**; quantity cannot exceed what is available.
   - **Buy:** next to the ticker show the **current price**.
5. **Quantity**, **Price** (unit label per §5), **Currency** (derived for security actions; default USD for cash actions).
6. **Commission** — default: the last commission entered (`tx.lastCommission`). **Other fee**.
7. **Amount** — cash types (with expressions, §8.9); for Buy/Sell a read-only computed total including fees, in money currency.
8. **Currency Conversion** fields per §8.5. **Order** fields per §8.6 (expiry date defaulting to one month ahead, stop price, manual/automatic checkbox, notes; TSL extras).
   - **Buy with Stop Loss:** a Buy has an optional "Stop Loss price" field (with expiry, default one month ahead, and the manual checkbox). When filled, saving creates the BUY and, in the same database transaction, a STOP_LOSS order for the **whole quantity bought**.
9. **Notes**.

Buttons: **Save** (save, close, return to the previous screen) · **Add** (save and keep the form open with the same account, ready for the next entry) · **Cancel**.

Validation errors are shown next to the field in plain language. A failed save must show the actual reason, never a generic "שגיאה בשמירת הפעולה".

### 9.5 Stop Loss screen

- Lists ACTIVE orders (toggle to include executed/cancelled/expired).
- Columns, in this order: **expiry date** (first; no registration date column), account, security, ticker, type (SL/TSL), manual (hand icon), quantity, buy price (average cost), current price, stop price, % buy→current, % buy→stop, % current→stop, TSL reference and step, notes, status.
- Filters: security, account. Sort on every column; default by expiry date ascending.
- Rows within 5 days of expiry (or past it) are red; triggered orders are highlighted.
- Actions: **Add** (opens the transaction form with Stop Loss preselected), Edit, Delete, **Execute** (§8.6). Returning from an edit keeps the account filter and sort.

### 9.6 Watchlist (מניות במעקב)

- Fields: date added, security (picker), alert price and current price **in the security's own currency**, direction, notes.
- Default order: date added, newest first. Filters: security/ticker, text in notes, date range, "alert reached".
- Add, **Edit**, Delete. A reached alert is highlighted and feeds the reminders (§7.9). Direction defaults to ABOVE when the alert price is above the current price, otherwise BELOW.
- Adding must persist reliably (it failed in the previous system); cover with an end-to-end test.

### 9.7 Tasks (משימות)

- A task belongs to a security (picker) and optionally an account, with a due date and a description.
- **Main list:** open tasks ordered by due date, overdue in red. Actions: **Edit**, **Mark done** (asks what was done → `done_note`, sets `done_at`), Delete.
- **Completed tasks** are not shown on the main screen. A "Completed tasks" button opens them in a **popup**: newest completion first, 10 rows visible with scrolling for more; filters: security/ticker, completion date range, partial text in the description.
- A task can be created from a holding, a security or the watchlist.

### 9.8 Securities Management (ניהול מניות)

- Columns: name, ticker, exchange, type, currency, industry, reference no., current price, **last update (date and time, manual or automatic)**, price source, accounts holding it (colour chips of the accounts that currently hold the security).
- Search works on **name and ticker** (ticker search was broken before). Filters: exchange, type, currency, held / not held, update failed.
- A row whose last automatic update failed or whose symbol was not found is **red**, with the error in a tooltip.
- **Update now** per row and for all (§6.4). **Double-click** a row opens the edit form.
- Add / Edit form: name, ticker, exchange (allowed set only), quote symbol, currency (USD, ILS, ILS Penny), type, industry, reference no., manual price, notes. Validation against the internet per §6.5.
- Delete is refused while transactions, watchlist items or tasks reference the security; the message lists them.
- **Import** (§12.1) and **Excel export** (including the reference number).

### 9.9 Account Management (ניהול חשבונות)

- Columns: colour, name, trading environment (סביבת מסחר), active, cash ILS, cash USD, **total in USD** (§8.4), holdings value, **number of securities currently held** (quantity > 0 only, matching My Portfolio), notes. Sort on every column.
- **Double-click** an account opens My Portfolio with that account selected in the global filter. "Total in USD" is red when negative.
- Add / Edit: name, trading environment, **colour** (picker; shown next to the account everywhere and on the securities it holds in Securities Management), active flag, notes. An inactive account is hidden from the transaction form and totals unless explicitly selected.
- Delete: confirmation that states that all its transactions (and tasks) will be deleted; then cascade.
- **Account Update** (the label for ACCOUNT_RESET; Hebrew "עדכון חשבון"): dialog with ILS cash and USD cash prefilled from the current balances, an editable date and time (default now), and a **red confirm button with a warning icon**. Confirming inserts an ACCOUNT_RESET transaction; from that point the account's cash is computed from this record onward.

### 9.10 Reports (דוחות)

**(a) Security Activity Report (דוח מניות).** All BUY and SELL actions. Filters: account, security/ticker, date range. Grouped by security, chronological; each row shows the action and the running position after it: cumulative quantity, average cost, invested amount, and — against today's price — unrealised P/L in money and percent; SELL rows show realised P/L computed by FIFO (§8.7), so that totals agree with report (b); the running average cost column uses the moving average. A summary line per security answers "how did this security do": total bought, total sold, realised P/L, unrealised P/L, total P/L and %.

**(b) Buy–Sell Pairs Report.** Filters: accounts (multi), securities (multi), ticker, from date, to date; the last filter used is restored. Default order: account, security, date. The owner can reorder columns by drag and drop (persisted). Content per security: each buy lot (date, account, quantity, price) with the sells matched to it by FIFO (date, account, quantity, price), realised P/L with its currency and P/L %. Pairs must be **visually obvious**: the buy line with its sells indented beneath it inside one bordered block, alternating block shading, open remainder marked "open". A subtotal after each security, a grand total at the end (per currency and converted), Excel export preserving the grouping.

### 9.11 Price Update (עדכון שערי מניות)

A fast manual price-entry screen, opened from the quick actions menu and from Securities Management.
- Columns, all sortable: security name, ticker, exchange, industry, last update, reference no., current price, **new price** (input).
- **Serial entry:** type a number and press Enter → the price is saved immediately (`price_source = 'MANUAL'`, last update = now) and focus moves to the new-price input of the next row in the current on-screen order. Empty Enter skips. Escape restores the field.
- Filters: name or ticker (partial), account holding the security, exchange, last-update date range (default: one month back).
- For ILA securities the input is in agorot and labelled so.

### 9.12 Settings

Language; quotes poll interval; GitHub owner/repo (auto-detected from the page URL) and token with a "Test connection" button; symbol list status and manual fallback; storage persistence status; backup and restore (§13); notification permission; "Rebuild derived data"; app version and schema version.

---

## 10. Excel export

Every grid: `.xlsx` with a header row, real number and date cell types (not text), column widths, frozen header, right-to-left sheet when the UI is Hebrew, and the totals row where the screen has one. File name `<screen>_<yyyy-MM-dd_HHmm>.xlsx`. The portfolio and securities exports include the reference number.

---

## 11. Data area (raw data access) — separate module

Purpose: give the owner direct, complete access to the stored data, independent of the business screens. It lives under its own route (`#/data`), has its own navigation, and depends only on the database layer, so it keeps working even if a business screen has a bug.

### 11.1 Table browser

- One screen per table and view: `accounts`, `securities`, `transactions`, `watchlist`, `tasks`, `fx_rates`, `settings`, `import_batches`, `saved_queries`, `audit_log`, `holdings_cache`, `cash_cache`, and the `v_*` views. A sidebar lists them with row counts.
- The grid shows **every column with its real name**, including ids, foreign keys and timestamps, with no business formatting (raw values; ILA prices in agorot).
- Per-column filters (text contains / equals, numeric and date ranges, is null), global search, multi-column sort, column show/hide and reorder, paging, row count and selection count.
- Click a foreign key to jump to the referenced row. A row detail panel shows the full record as a form and as JSON.
- Export the current view or the whole table to **XLSX, CSV or JSON**.
- **Edit mode** (off by default; a clearly visible switch with a warning): add, edit, duplicate and delete rows on base tables. Edits go through the same Zod validation and foreign-key rules; a "force" option allows saving a row that breaks a business rule (for repair work) after an extra confirmation. Deletes always confirm and state cascades. Views, cache tables and `audit_log` are read-only. `settings.github.token` is masked and cannot be exported.
- After any change, derived caches are rebuilt and business screens are invalidated.
- Every change is recorded in `audit_log` with before/after JSON and origin `DATA_AREA`.

### 11.2 SQL console

- A query editor (monospace, multi-line, Ctrl+Enter to run) with a result grid and export of results.
- Default **read-only**: only a single `SELECT` / `WITH … SELECT` / `PRAGMA table_info` statement is accepted; enforce by opening a read-only connection or by statement inspection through SQLite's authorizer, not by string matching alone.
- A "write mode" switch (with warning) allows `INSERT/UPDATE/DELETE`; before each write statement the app takes an automatic backup snapshot (kept in OPFS, last 5) and logs the statement in `audit_log` with origin `SQL_CONSOLE`. DDL is refused.
- Schema panel listing tables, columns, types and indexes. Saved queries (`saved_queries`) with a starter set: cash per account, holdings with value, transactions per month, realised P/L by security, commissions per year.
- Note for the owner in `docs/DATA_ACCESS.md`: the dialect is SQLite, with a short list of differences from T-SQL (`LIMIT` instead of `TOP`, `||` for concatenation, `strftime`, no `ISNULL` → `IFNULL`/`COALESCE`).

### 11.3 Whole-database access

- **Download database** as a real `.sqlite` file that opens in DB Browser for SQLite, DBeaver or any SQLite client.
- Export all tables to one XLSX workbook (a sheet per table) or a JSON file.
- Restore from a `.sqlite` or JSON backup (§13).
- Audit log viewer with filters by table, action, origin and date.

---

## 12. Imports

All imports share one flow: choose file → parse → **preview grid** showing each row's status (new, update, duplicate, error with reason) → the owner ticks what to import → commit in one database transaction → summary stored in `import_batches`. Nothing is written before the owner confirms.

### 12.1 Securities workbook (the attached sample — mandatory, exact format)

Place the owner's sample in `/fixtures/securities-load-sample.xlsx` (ask the owner for the file) and build tests on it.

Format facts established from the sample:
- One sheet named `קובץ מניות לטעינה`, right-to-left, header in row 1:

| Col | Header | Maps to | Sample values |
|---|---|---|---|
| A | שם נייר הערך | name | Excel **Stocks linked data type**; reads as the error `#VALUE!` outside Excel |
| B | טיקר המניה | ticker | `NVDA`, `MSTR`, `GRNY` |
| C | מטבע | currency | `USD` |
| D | בורסה | exchange | `Nasdaq Stock Market`, `NYSE Arca` |
| E | סוג נייר ערך | security_type | `Stock`, `ETF` |
| F | מחיר נוכחי | current_price | **text** with symbol and spaces: `" $179.83 "` |
| G | תחום | industry | text with surrounding spaces; may be `#VALUE!` (ETF) |
| H | עדכון אחרון | price_updated_at | Excel date-time |

- Rows 5–16 of the sample are unfilled template rows in which every cell is `#VALUE!`.

Rules:
1. Match headers by text (trimmed), not by position; report missing columns.
2. Skip a row whose ticker is empty or an error value. Report the count of skipped template rows without treating them as errors.
3. Trim all text. Any cell that is an error value becomes empty.
4. Price: strip currency symbols, spaces and thousands separators, then parse as a decimal.
5. Exchange mapping (case-insensitive, extendable table): `Nasdaq Stock Market` → NASDAQ; `New York Stock Exchange` → NYSE; `NYSE Arca` → NYSE_ARCA; `NYSE American` → NYSE_AMERICAN; `Tel Aviv Stock Exchange` → TASE; also the MIC codes XNAS, XNYS, ARCX, XASE, XTAE. Unknown exchange → row error.
6. Type mapping: `Stock` → STOCK, `ETF` → ETF, `Bond` → BOND, `Fund`/`Mutual fund` → FUND, else OTHER.
7. Currency: USD, ILS; `ILA`, `ILS Penny`, `אגורות` → ILA.
8. **Name resolution**, in order: (a) the linked data type's display text, read from the workbook package — the cell's `vm` attribute indexes `xl/metadata.xml`, which points into `xl/richData/rdrichvalue.xml`, where the entity's display string looks like `NVIDIA CORPORATION (XNAS:NVDA)`; unzip with fflate and read these parts directly, since spreadsheet libraries return only the error; (b) the name from the master list or quote metadata for that ticker; (c) the ticker itself, flagged "name missing" in the preview. If (a) proves unreliable, ship (b) and (c) and say so.
9. Upsert key: ticker + exchange. Existing securities are updated only in the fields the owner ticks in the preview (default: price, industry, last update).
10. After commit, sync `symbols.json`.

Also accept a plain version of the same sheet in which column A is ordinary text, and provide "Download template" that produces it. Add an optional ninth column `מספר נייר` (reference no.) to the template; its absence is not an error.

### 12.2 Transactions CSV exported by the existing system (mandatory, exact format)

Place the owner's file in `/fixtures/transactions_2026-11-15_1.csv` (ask the owner for it) and build tests on it. This import is also how the owner migrates history from the existing system.

Format facts established from the sample:
- UTF-8 **with BOM**, LF line ends, comma-separated, header row, **newest row first**. 69 data rows, one account (`דירה - אינטר`), dates 07/07/2026 – 13/11/2026.
- Columns: `תאריך` (dd/MM/yyyy), `שעה` (HH:mm), `חשבון`, `סוג פעולה`, `נייר ערך`, `טיקר`, `כמות`, `מחיר`, `סכום`, `מטבע`.
- There are **no** columns for exchange, commission, order expiry, conversion details or account-update balances.
- Numbers carry floating-point noise (`9900.289999999999`, `0.08000000000000007`).

Type mapping (`סוג פעולה`, extendable table; unknown label → row needs the owner's choice):

| Label in file | Type | Seen in sample |
|---|---|---|
| קניית נייר ערך | BUY | 31 |
| מכירת נייר ערך | SELL | 30 |
| הוראת Stop Loss | STOP_LOSS | 4 |
| הפקדת כסף | DEPOSIT | 3 |
| עדכון חשבון | ACCOUNT_RESET | 1 |
| משיכת כסף, קבלת דיבידנד, תשלום מס, עמלה, המרת מטבע, Trailing Stop Loss | WITHDRAWAL, DIVIDEND, TAX, FEE, FX_CONVERSION, TRAILING_STOP_LOSS | not in sample; confirm the exact labels with the owner |

Rules:
1. Decode with BOM handling; match headers by text. Process rows **oldest first** (reverse file order); rows with the same date and time keep that reversed order, so a buy is applied before the Stop Loss entered in the same minute.
2. Derive values (rule 4) from the numbers as read, then round money to 2 decimals and prices/quantities to 6.
3. Store `שעה` in `trade_time`.
4. **Buy / Sell with a ticker:** quantity and price from the file. `סכום` is the cash amount **including the commission**, so derive `commission = סכום − quantity × price` for a buy and `quantity × price − סכום` for a sell (the sample gives 2.00 or 2.50 on almost every row; 1.98, 2.48 and 2.49 also occur and are valid). If the derived commission is negative or larger than 1 % of the gross plus 5, flag the row for review instead of importing it silently.
5. **Deposit / Withdrawal and other cash types:** amount from `סכום` (the sample repeats it in `מחיר`; ignore that column).
6. **Stop Loss:** quantity and stop price from the file; `סכום` is empty. The file has no expiry date, so the preview requires one, with a bulk "set expiry for all" control. Orders whose position no longer exists at the end of the import are imported as CANCELLED.
7. **Account Update:** the file carries no balances (ignore its `מטבע` value). The preview asks for the ILS and USD balances for that date, or lets the owner skip the row.
8. **Securities:** match by ticker against the `securities` table; if the ticker exists on more than one exchange, the row's currency decides (ILS = Tel Aviv, USD = US; owner, 2026-12-30), and the owner chooses only when that leaves more than one. For an unknown ticker the preview shows one line per ticker with the name from the file, the master-list match if any (§6.5), and a choice **listed / custom** that the owner must confirm before the transactions are committed. Default to custom when there is no master-list match or when the master-list name shares no word with the name in the file (a short ticker such as `CC` can collide with a real symbol). The 21 tickers in the sample include four that the owner uses for hand-tracked option strategies: `YOS`, `CC`, `CSP`, `ALBA.O`.
9. **Custom-security rows** may have a negative price (option premium received) or an empty price and amount (import as price 0, amount 0). The cash formulas of §8.1 apply unchanged.
10. **Buy / Sell rows with no security** (seven in the sample: only an amount, e.g. 8,000 / 1,748 / 311 USD) cannot be interpreted from the file. Never guess. The preview lists them as "needs classification" and the owner chooses per row: Deposit, Withdrawal, Dividend, Tax, Fee, or skip.
11. **Incomplete history:** the sample starts mid-history, so some sells have no earlier buy (ALAB 45, LIN 15, AVGO 44). When the chronological check of §8.2 fails, the preview shows each such security and offers: (a) enter an **opening position** (date, quantity, average price), stored as a BUY with `is_opening = 1`, which adds quantity and cost basis but has **no cash effect**; (b) import an earlier export first; (c) skip that security's rows. The import must never produce a negative holding.
12. Unknown account names are offered for creation. Every imported row stores its `source_hash`; duplicates are handled per §8.8, so re-importing the same file or an overlapping export adds nothing, even for rows the owner reclassified or completed in the preview.
13. The preview ends with a reconciliation panel: rows read, imported, skipped, needing input; resulting positions and cash per account, for the owner to compare with the existing system before confirming.

### 12.3 Transactions template and other formats

- The app also provides its own template (Hebrew and English headers both accepted) with the full field set: account, date, time, type, ticker, exchange, quantity, price, currency, commission, other fee, amount, FX from/to/amount/rate, order expiry, notes. Its export counterpart (Transactions → Export) writes the same layout, so export → import round-trips losslessly.
- **Column-mapping mode:** for any other spreadsheet or CSV (broker exports such as Meitav or Mizrahi), the owner maps the file's columns and type values to the app's fields once and saves the mapping as a named preset. Ship no hard-coded broker formats until the owner provides real sample files.
- All paths validate rows in chronological order through the same engine as manual entry.

### 12.4 Data-area import

Per-table CSV/XLSX import in the Data area (Edit mode), matching columns by name, with the same preview step and audit logging.

---

## 13. Backup, restore and data safety

Browser storage belongs to one browser profile on one device and is erased if the owner clears site data. Therefore:
1. Settings → Backup: **Back up now** produces `stock-tracker-backup_<timestamp>.sqlite` (and optionally JSON). The GitHub token is stripped from backups.
2. Where the File System Access API is available (Chrome on desktop and Android), the owner can choose a backup file location once; the app then writes a fresh backup after each session with changes when permission is still granted, and otherwise shows a one-click "backup overdue" banner. Elsewhere, fall back to a normal download.
3. **Restore** from a backup file: validates the schema version, runs migrations if the backup is older, shows record counts, asks for confirmation, replaces the database, logs origin `RESTORE`.
4. Moving data between the PC and the phone is done by backup and restore; say this clearly in the user guide. There is no automatic sync.
5. Before every schema migration and before every SQL-console write, snapshot the database inside OPFS (keep the last 5).
6. The database lives under an app-specific OPFS directory and name (`stock-tracker-v1`). Note in `docs/SETUP.md` that all GitHub Pages sites of one user share the origin `<user>.github.io`, so another Pages project of the same user could technically read this storage; a custom domain removes that.
7. Content-Security-Policy meta tag: `default-src 'self'`; `connect-src` limited to the site itself, `raw.githubusercontent.com`, `api.github.com` and `api.frankfurter.dev`; add `'wasm-unsafe-eval'` for SQLite. No analytics, no third-party scripts, no external fonts.

---

## 14. Internationalisation and layout

- Hebrew: `dir="rtl"`, `lang="he"`; English: `dir="ltr"`. Switching language flips the whole layout without reload.
- Tickers, numbers, currency amounts and English names are wrapped in `<bdi>`/`dir="ltr"` so they do not reorder inside Hebrew text.
- Transaction type names are localised as defined in A1; internal codes such as `ACCOUNT_RESET` never appear in the UI.
- Font: system font stack with good Hebrew coverage. Minimum touch target 44 px on mobile.

---

## 15. Non-functional requirements

- Works offline for everything except price/rate refresh and GitHub calls; shows an "offline" indicator.
- Any screen renders in under 1 s with 20,000 transactions on a mid-range Android phone; derived data is recomputed incrementally per affected account.
- All writes that touch several rows (cascade cancel, order execution, imports) are single database transactions.
- Errors: a global error boundary with a readable message, a "copy details" button and the Data area still reachable.
- Accessibility: keyboard operable forms and tables, visible focus, labels on all inputs, colour never the only signal (red rows also carry an icon).
- No secrets in the repository. The token exists only in the owner's browser.

---

## 16. Testing

Unit tests (Vitest) for every rule in §8, including the acceptance scenarios in §20 as named tests. Repository tests against in-memory SQLite including cascade delete and migrations. Import tests on the sample workbook. Playwright end-to-end for: first-run setup; add account, security, buy, partial sell, full sell; edit a SELL; FX conversion both directions; Stop Loss create → execute with a sale date; "Sell" from the portfolio cancelling orders and tasks; watchlist add/edit; task lifecycle; account update; both reports with export; Data area browse, edit with audit entry, SQL console read-only enforcement; backup → wipe → restore; language switch; window resize and a 360 px viewport on every screen (no horizontal page overflow, no clipped dialogs).

The workflow script gets its own tests with recorded responses, including HTTP 429, a missing symbol and an ILA quote.

---

## 17. Deployment and owner setup checklist

Provide `docs/SETUP.md` (Hebrew) with these steps, each with screenshots or exact menu names:
1. Create a public GitHub repository; push the project.
2. Settings → Pages → Source: GitHub Actions. `deploy.yml` builds with `base: '/<repo>/'` and deploys using the official Pages actions (`actions/configure-pages`, `actions/upload-pages-artifact`, `actions/deploy-pages`; use their current major versions; permissions `pages: write`, `id-token: write`).
3. Create the `data` branch with an initial `symbols.json` (the deploy workflow can create it if missing).
4. Enable the `quotes` workflow; run it once manually.
5. Create a fine-grained token (this repository only; Contents and Actions read/write); paste it into Settings in the app; press "Test connection".
6. Open the site on the PC and the phone; install it as an app; allow persistent storage; choose a backup location.
7. Troubleshooting: stale prices (re-enable the scheduled workflow), token expired, storage cleared (restore from backup).

Also provide `docs/USER_GUIDE.he.md` covering every screen, and `docs/DATA_ACCESS.md` (§11).

---

## 18. Milestones

Each milestone ends with a working deployable build, passing tests, and a hand-off note.

- **M0 — Foundations and risk spike.** Scaffold, CI deploy to Pages, SQLite persistence proven on Chrome desktop **and** Chrome Android on the real Pages URL (data survives restart), single-tab guard, quotes workflow fetching three symbols (`NVDA`, one NYSE Arca ETF, one `.TA`) and the USD/ILS rate, app reading `quotes.json` cross-origin, token write of `symbols.json`, workflow dispatch. Record what was verified and which fallback, if any, was taken. Confirm assumptions A1–A3 and §19 with the owner.
- **M1 — Data layer and domain engine.** Schema, migrations, repositories, all of §8 with unit tests, derived caches.
- **M2 — Core entry.** Settings, quick actions menu, paging, Accounts, Securities Management (incl. price update and failure colouring), transaction form and log, Price Update screen, global account filter, delete confirmations.
- **M3 — Portfolio views.** My Portfolio, Dashboard, FX rate display and override, Excel export.
- **M4 — Orders, watchlist, tasks, reminders.**
- **M5 — Reports.**
- **M6 — Data area, SQL console, backup/restore.**
- **M7 — Imports** (securities workbook §12.1, existing-system transactions CSV §12.2, transactions template and mapping presets §12.3, Data-area import §12.4).
- **M8 — Hardening.** Full bilingual pass, responsive pass on Android, PWA install, performance check, end-to-end suite, documentation.

The system is done when every screen in §9 and §11 works on the deployed site on desktop and Android in both languages, all scenarios in §20 pass as automated tests, and the owner has completed §17 once successfully.

---

## 19. Corrections and interpretations of the source (deliberate)

1. **P/L formula.** The source writes (average − current) × quantity; that gives a negative number for a gain. Implemented as (current − average) × quantity.
2. **P/L %.** The source writes average ÷ (average − current). Implemented as (current − average) ÷ average, which is what the source's own report example uses ((12 − 5) / 5 = 140 %).
3. **Conversion example.** The source says 1,000 ILS at 3.2 gives 320 USD. 1,000 ÷ 3.2 = **312.50** USD; the app produces 312.50.
4. **Account total in USD.** The source writes USD + ILS × rate. With the rate defined as ILS per USD the correct form is USD + ILS ÷ rate.
5. **Stop Loss fields on a buy.** Stop Loss is its own action type (27/10); the optional stop price on a Buy (09/04/2026) is a shortcut that creates such an order. My Portfolio shows the values from active orders.
6. **Trade currency.** The source says any action can be in USD or ILS. For buys and sells the currency follows the security's quote currency (otherwise P/L against the quoted price is meaningless); cash actions and conversions are free.
7. **Trailing Stop Loss** was left unfinished in the source (the last item is blank). §8.6 defines a ratcheting trigger with no automatic execution. Confirm with the owner.
8. **"Transfer" (העברה)** appears once in the original prompt among action types and is never defined. Not implemented; deposit and withdrawal cover cash movement. Ask the owner whether transfers of securities between accounts are needed.
9. **Meitav and Mizrahi files** are referenced but were not provided. The samples are the securities workbook and the existing system's transactions CSV. Broker formats are handled by mapping presets (§12.3).
10. **Notifications** are limited to in-app reminders and notifications while the app is open, because there is no server.
11. **Dashboard cash example.** In the source's walk-through the last step (11 × 224.48 = 2,469.28 out of 2,477.00 USD) is said to leave 0 USD; without a commission it leaves **7.72 USD** (see §20.1).
12. **Hand-tracked option strategies.** The existing data contains pseudo-securities with negative prices. They are supported as custom securities rather than rejected; real option contracts (strike, expiry, multiplier) are out of scope.
13. **Untyped rows in the CSV export.** Seven buy/sell rows have no security. Their meaning is unknown; ask the owner what they were (likely another action type that the old export mislabelled) and add a mapping rule only if a reliable one exists.
14. **Time of day.** The original spec has only a date; the existing data has a time, so an optional `trade_time` was added for ordering.
15. **"Delete" of orders on sale.** The source says to delete a Stop Loss when its security is sold. Orders are set to CANCELLED instead, so the history remains visible; they never appear as active.
16. **Partial-sale check (06/11 item 7).** The source notes "21 × 2290.7, sold 9, 12 remain at 2365.6" as something to check. Under the moving-average method the remaining 12 keep an average of 2,290.70 (§20.4). Confirm with the owner that 2,365.6 was the old system's error and not an expected value.
17. **Type names.** An early request asked for English type names and a later one for the Hebrew label "עדכון חשבון"; type names therefore follow the UI language (A1).

---

## 20. Acceptance scenarios (must exist as automated tests)

**20.1 Cash walk-through (one account).** Deposit 36,645 ILS → ILS 36,645.00. Buy security A for 13,476.60 ILS total → 23,168.40. Buy KSM for 13,259.40 → 9,909.00. Buy IBI for 9,909.00 → 0.00. Deposit 9,000 ILS → 9,000.00. Convert 9,000 ILS, entering the to-amount 2,477.00 USD (rate recomputed as 3.633428) → ILS 0.00, USD 2,477.00. Buy 11 AMZN at 224.48 USD, no commission → USD 7.72; the same with commission 7.72 → USD 0.00. Portfolio then shows 11 AMZN, cost 2,469.28 USD.

**20.2 Conversion.** 1,000 ILS at rate 3.2 → ILS −1,000.00, USD +312.50; factor field shows 0.3125. 100 USD at 3.2 → USD −100.00, ILS +320.00; factor shows 3.2. Choosing from-currency ILS sets to-currency USD automatically. Converting 197 ILS changes total portfolio value (in either currency) by no more than rounding; it must not jump (the previous system showed a rise of about 630 USD).

**20.3 Closed position disappears.** Buy 6,606 units of IBI on 16/06, sell 6,606 on 15/10 in the same account: IBI is absent from My Portfolio, the Dashboard chart and the account's "securities held" count; both transactions remain in the log.

**20.4 Partial sale.** Buy 21 at 2,290.70; sell 9 at any price → 12 remain, average cost **2,290.70**, purchase cost 27,488.40.

**20.5 Staged buys.** Buy 10 at 5.00, buy 5 at 6.00 → 15 units, average 5.3333, cost 80.00. With current price 12.00: value 180.00, P/L 100.00, P/L % 125.00.

**20.6 FIFO report.** Continuing 20.5, sell 15 at 7.00: lot 1 (10 @ 5) realises 20.00 (40 %), lot 2 (5 @ 6) realises 5.00 (16.67 %); security subtotal 25.00 on cost 80.00 (31.25 %); proceeds 105.00.

**20.7 Overselling.** Selling more than is held is rejected in the form, in import and in the Data area (without "force"). Deleting a BUY that a later SELL needs is rejected with an explanation.

**20.8 Editing a sale.** An existing SELL of the full position can be opened, its price and date changed, and saved.

**20.9 ILA security.** A TASE security quoted at 6,120 agorot: buying 100 units at 6,120 reduces ILS cash by 6,120.00; My Portfolio shows price 61.20 ₪ and value 6,120.00 ₪.

**20.10 Stop Loss.** Creating an order changes neither cash nor quantity. An order expiring in 4 days is red. Executing it with sale date D creates a SELL dated D at the stop price linked by `origin_order_id`, increases cash accordingly and leaves the order as EXECUTED, off the active list. The dialog title is "Confirm".

**20.11 Sell from portfolio.** With two active orders and one open task on account X / security S, selling the whole position through the row's Sell action cancels both orders and the task; orders and tasks of other accounts for S are untouched.

**20.12 Account Update.** Balances ILS 150 / USD 20; Account Update dated today to ILS 1,000 / USD 0; a later deposit of 50 USD → ILS 1,000.00, USD 50.00. Transactions dated before the update no longer affect cash; holdings are unaffected.

**20.13 Account deletion.** Deleting an account after confirmation removes its transactions and tasks; securities remain.

**20.14 Filter persistence.** Choose account X on Dashboard; open My Portfolio, Transactions, Stop Loss, Reports: all show X. Reload the app: still X.

**20.15 Dashboard equals Portfolio.** For "all accounts" and for each single account, cash ILS, cash USD and totals are identical on both screens, and typing in the portfolio search box does not change them.

**20.16 Price failure.** A security whose symbol returns NOT_FOUND is red in Securities Management, keeps its previous price, and its last-update time does not change. A successful update, manual or automatic, sets the last-update date and time.

**20.17 Import sample.** Importing the sample workbook yields exactly three securities (NVDA / NASDAQ / STOCK / 179.83 / "Semiconductors & Semiconductor Equipment"; MSTR / NASDAQ / STOCK / 296.76 / "Software & IT Services"; GRNY / NYSE_ARCA / ETF / 25.31 / no industry), 12 template rows skipped, no errors. Importing it a second time creates no duplicates.

**20.18 Data area.** Every table is browsable; an edit in Edit mode appears in the business screens and in `audit_log`; the SQL console rejects `DELETE` in read-only mode; the downloaded `.sqlite` file opens in an external SQLite client and contains the same row counts.

**20.19 Backup round trip.** Back up, clear site data, restore: all screens show the same figures as before.

**20.20 Amount expression.** Typing `18+100` in a deposit amount stores 118.00.

**20.21 Import of the transactions CSV sample.** Parsing `transactions_2026-11-15_1.csv` reads 69 rows: 31 BUY, 30 SELL, 4 STOP_LOSS, 3 DEPOSIT (2,128 + 2,850 + 120 = 5,098.00 USD), 1 ACCOUNT_RESET; one account; 21 tickers. The preview reports 7 rows needing classification, 4 Stop Loss rows needing an expiry date, 1 Account Update needing balances, 3 securities with incomplete history (ALAB −45, LIN −15, AVGO −44), and the unknown tickers awaiting a listed/custom choice (the test marks `YOS`, `CC`, `CSP`, `ALBA.O` as custom, using a fixture master list). Derived commissions (derived before rounding; LIN 15 × 510.045 with amount 7,648.175 → 2.50): the ISRG buy of 13/11/2026 (10 × 446.88, amount 4,470.80) → 2.00; the BE sell of 05/11/2026 (50 × 179, amount 8,947.50) → 2.50. After the owner supplies opening positions for the three securities and resolves the flagged rows, the resulting holdings are HPE 100, ISRG 35, MMM 55 and nothing else among exchange-listed securities. Importing the file a second time imports 0 rows.

**20.22 Buy with Stop Loss, and no orphan orders.** A Buy of 55 units with stop price 173 creates the BUY and an ACTIVE order for 55 expiring one month later. Selling 20 through the form reduces the order to 35. Selling the remaining 35 by any route (form, import, executing another order) leaves no ACTIVE order for that account and security.

**20.23 Price Update screen.** With three securities listed, typing a price and Enter three times updates all three prices and their last-update times, moving down one row each time in the on-screen sort order.

**20.24 Paging and defaults.** A table with 100 rows shows about 15 per page with the pager above it; totals cover all 100. A date filter opened for the first time spans one month back to today. A new Stop Loss defaults to an expiry one month ahead. Double-clicking an account opens My Portfolio filtered to it.
