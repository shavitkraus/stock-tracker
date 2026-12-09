# Spec addendum — owner decisions of 2026-11-15

Supplements `STOCK_TRACKER_SPEC.md` v1.1. Where the two differ, this file wins.

## A. Approvals

- Dependency list of §3.2 approved, plus `date-fns-tz` (time-zone conversion) and `@dnd-kit/core` (column drag in report b). Exact versions are still to be approved before the first install.
- Project folder: `C:\Users\shavitk\stock-tracker`.
- Assumptions A1–A3 stand unless the owner says otherwise.

## B. Securities import (replaces §12.1 and §20.17)

The mandatory format is the existing system's CSV export `stocks_2026-11-15.csv` (fixture: `/fixtures/stocks_2026-11-15.csv`), not the xlsx workbook with linked data types. The xlsx reader of §12.1 rule 8(a) is dropped.

- Columns (matched by trimmed header text): `שם` name, `טיקר` ticker, `מספר בורסה` reference_no, `סוג` type, `בורסה` exchange, `מטבע` currency, `תחום` industry, `מחיר נוכחי` current_price.
- 216 data rows. Only these securities are loaded; the master list (§6.5) is used only to validate and correct, never to add securities.
- Type mapping: `מניה` → STOCK, `ETF` → ETF, `קרן נאמנות` → FUND, `אחר` → OTHER, `אופציה` → **row is not loaded** (see D).
  - Exception: `QUBT` is marked `אופציה` in the file but is a stock; load it as STOCK.
- Exchange mapping: `תל אביב` → TASE, `NASDAQ`, `NYSE`. The value `USD` (12 rows) is invalid; resolve the exchange from the master list.
- Exchanges are corrected to the real listing according to the master list (e.g. MSFT → NASDAQ, SPY → NYSE_ARCA). Every correction is shown in the preview.
- Ticker corrections: `OMDS` → `ONDS`, `POMY` → `PONY`, `NOV` → `NVO`, `TESM` → `TSEM`. A corrected row that collides with an existing (ticker, exchange) is merged into it.
- Duplicates are merged into one row: `HPQ` (keep the later row, price 30.91), `IWM` (one row, NYSE_ARCA).
- TASE prices in the file are in **ILS**, not agorot; store with currency ILS. Automatic quotes arriving in ILA are normalised per §6.4.
- TASE ETFs and mutual funds whose ticker is an internal name with no Yahoo symbol are loaded as TASE with `quote_symbol = NULL` and manual price (`price_source = 'MANUAL'`); they are never sent to the quotes workflow.
- `CSPX.LN` and `HAM:IUSQ` (non-TASE, non-US listings) are loaded as manually priced custom securities.
- `reference_no` is stored as trimmed text even when it is not numeric.

## C. Transactions import (amends §12.2 and §20.21)

- Fixture file: `transactions_2026-11-15.csv` (identical to `transactions_2026-11-15 (1).csv`).
- Rows whose ticker is an option pseudo-security (`YOS`, `CC`, `CSP`, `ALAB.O`) are **not imported at all**. The preview lists them as excluded. §20.21 expectations must be re-derived from the fixture accordingly.

## D. Options (new §9.13, new milestone after M4)

Options replace the "custom securities for option strategies" idea of §1 and §19.12. The option rows of the securities file (`CSP`, `CC`, `LSF`, `LEAPS`, `ALAB.O`, `YOS`) are not loaded as securities.

### D.1 Option record

Required: account, option type (PUT / CALL), side (BUY / SELL), underlying (picked from `securities` by name or ticker, §7.7), expiry date, strike, delta, IV, quantity (contracts), price.
Optional: strategy, commission (open and close), notes.

- Display name, generated: `<TICKER> <MonDD>'<YY> <strike> <C|P>`, e.g. `HPE Nov06'26 76 C`. No "Taker" word.
- **Contract multiplier is 100.**
- Quantity is signed: negative for SELL (e.g. −1), positive for BUY. The minus sign is displayed to the left of the number.
- Total (`סה"כ`) = quantity × price × 100, therefore negative for a sold option. Shown in the list and in the add/edit form.
- Money is always **USD**. Cash effect on the account's USD balance = −total − commission (selling adds, buying subtracts).

### D.2 Closing

- A "Close" button performs the opposite action (closing a bought option sells it, and vice versa) for the **whole quantity**, with the opposite cash effect. Partial close is done by splitting the record manually.
- Open and close are stored on the same option record; realised P/L is shown on it: green when positive, red with a minus when negative.
  - Bought at 100, closed at 120 → +20. Sold at 100, closed at 90 → +10. Sold at 100, closed at 120 → −20. (Per-contract figures are then × quantity × 100, minus commissions.)
- **Expiry:** an option whose expiry date has passed and that was not closed is closed at price 0; the whole premium becomes the profit or loss. The close price can be edited afterwards and the P/L is recomputed.

### D.3 Screen

- Behaves like the securities/portfolio screens: global account filter, sorting, paging, Excel export, edit (pencil icon), delete with confirmation.
- Filters: expiry date, underlying, type (PUT/CALL), side (BUY/SELL), state (all / expired / not expired; default **not expired**).
- If the option belongs to a strategy, the strategy name is shown and links to the strategy.
- **My Portfolio** shows open options in a separate section below the securities, with total premium. Options are not included in holdings market value or "% of portfolio" (no automatic option prices).

### D.4 Strategy

A simple entity for now: name and notes, with a screen listing its options and their total P/L. Linking a strategy to one or more options in a richer way comes later.

## D.5 Milestone order (owner, 2026-12-03)

The owner's two files are imported early so the app shows real data from M3 on:
- **M2** adds a one-off import of `stocks_*.csv` (rules of §B) and `transactions_*.csv` (rules of §C), with a preview, duplicate skipping and an import batch that can be undone.
- **M7** keeps the general imports: the Excel securities workbook, transactions template, mapping presets and the Data-area import.

- **M5** is Reports (§9.10). The options and strategies screen (§D) is its own milestone after M5. The reports cover securities only; option P/L stays on the options screen.

## D.6 Tasks and sales (owner, 2026-12-03; amends §9.2 and §20.11)

Tasks are not tied to the holding in an account. A sale that closes a position does not cancel any task. If the security has active Stop Loss orders in that account, they are closed (cancelled) with the sale, as the orphan-order rule already requires. A task is closed only by the owner: Done, with a note.

## D.7 Manual option prices (owner, 2026-12-09)

Option prices are **entered by hand only**; the app never fetches them. An open option has a last price (USD per unit), the previous price entered and the time the last one was set (`options.last_price`, `prev_price`, `last_price_at`, migration 006). Entering a new price moves the current one to "previous"; the daily change is measured against that previous manual price, not against a market close. The price is set from the options table ("Update price" row action) or the option form; the Price Update screen stays securities-only.

The options table shows broker-style columns: instrument (`QQQ Jan15'27 600 Put`, underlying name below), position (signed), last, change % = (last − previous) ÷ previous, cost basis = quantity × open price × 100, market value = quantity × last × 100, average price (open price), daily P&L = quantity × (last − previous) × 100 and unrealised P/L = market value − cost basis (open options only, commissions not included). "—" where no price was entered. This does **not** change §D.3: options stay out of holdings market value and "% of portfolio".

## E. Open questions carried over from §19

Items 7 (Trailing Stop Loss definition), 8 (transfers of securities between accounts) and 16 (2,365.6 in the partial-sale note) still await the owner's answer. None blocks M0.

## F. Proposed, not yet confirmed

- CSP: add `style-src 'self' 'unsafe-inline'` (needed by Radix and Recharts inline styles); scripts stay `'self'`.
- The GitHub token is stripped from the "Download database" `.sqlite` file as well as from backups.

## G. Several tabs (owner, 2026-12-07; supersedes §3.4)

The app may be open in several tabs or windows at once. `opfs-sahpool` still allows one connection, so one tab owns the database (the first to hold the Web Lock `stock-tracker-db`) and the other tabs read and write through it over a BroadcastChannel. Each operation holds the cross-tab lock `stock-tracker-db-op`, so transactions from different tabs never interleave. When the owner tab closes, another open tab takes the database over by itself; an operation in flight at that moment fails with a message and is not saved. After a write in one tab, the other tabs refresh their screens. Background jobs (price polling, option expiry, strategy catalogue sync, OS notifications) run in the owner tab only; "Update now" works in any tab. The "already open in another tab" / "Use here" screen is gone. Implementation: `src/db/tabs.ts`.
