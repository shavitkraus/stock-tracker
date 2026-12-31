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
- Exception (owner, 2026-12-16): TASE products named by manager and fund number (`HRL.F7`, `IS.FF702`, `MORE.S2`) are on Yahoo with a dash, `HRL-F7.TA`. They get that symbol and are priced automatically. `MTF.F53` and `SI.FF101` are not there and stay manual. Importing the file again fills in a missing symbol of an existing security and never replaces one that is set.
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

## H. One account filter, dashboard, option form (owner, 2026-12-14; amends §7.1, §9.1, §9.10 b)

- **One account filter.** The picker in the top bar (on a phone, its second line) is the only one. The screens' own account filters are gone, including the multi-account pick of the Buy–Sell Pairs report, and an account remembered by an older version is ignored. Forms (transaction, option, task) keep their account field: it is part of the record.
- **USD/ILS rate** sits in the top bar on every screen.
- **Dashboard** fits a 16:9 desktop window without page scrolling: portfolio value, unrealised P/L, holdings, ₪ cash and $ cash in one row (from 1280 px), then allocation and cash per account, then Stop Loss, tasks and watchlist. Panels scroll inside when they hold more. The allocation chart names at most 8 securities; the rest are grouped into "Other".
- **Option form:** type and side are one "Action" field (buy CALL, sell CALL, buy PUT, sell PUT). Storage is unchanged.

## I. Strategies (owner, 2026-12-14; amends §D.4)

- **Cards and popup.** The Strategies screen shows small cards, about six on a desktop screen (three in a row from 1280 px): name, start of the explanation, payoff sketch (or the legs of an own strategy). A click opens the full description in a popup; from there the strategy's page (options and notes), "Add option" and, for an own strategy, "Edit". The owner's own strategies come first, then the catalogue by level; "Show all / Hide all" works per level.
- **The owner's own strategy** has a name, a direction (bullish, bearish or none), a short explanation, legs (action, quantity, note) and execution notes, and can be edited at any time. Stored in `option_strategies` (migration 007): `direction`, `summary`, `legs` (JSON); execution notes are the existing `notes` column. Legs are a plan: they have no strike or price and do not create options.
- **Built-in strategies** keep their texts and legs; only the owner's notes and the "show" switch change.

## J. Options screen, option expiry alert, reports, watchlist, tasks (owner, 2026-12-14; amends §7.9, §9.6, §9.7, §9.10, §D.3, §D.6)

- **Options screen.** Default filter: **open** options; the state filter is open / closed / expired / all. Type and side are one "Action" filter and column. The state is a coloured dot beside the name, with a legend (green open, grey closed, amber expired, red past its expiry and not closed yet). The table fits the window's width: small type, the closing columns appear only when closed options are listed and the price columns only when open ones are; secondary columns are in the column chooser. Commissions are in the Excel export only.
- **Option and its underlying.** `options.underlying_security_id` (foreign key to `securities`) is the link. The options table and the option form open the underlying security, and the Data area shows the name of the linked row beside every account, security and strategy key.
- **Alert before an option expires.** Settings → Alerts: number of days before the expiry (default 7; 0 = the expiry day only; empty = none), stored in `ui.reminders.optionExpiryDays`. An open option within that many days appears in the reminders, as a badge on "Options" and, when allowed, as a browser notification.
- **Buy–Sell Pairs.** Status filter: all / without open / only open. Columns: row, date, quantity, price, buy total, sell or current total, fees, P/L, P/L %; account, security and currency are in the group's heading and in the export. The sale or current price is green above the buy price and red below it. There is one P/L: realised on a sale, unrealised on open units, always sell total − buy total, **before fees**. Buy fees are on the buy line, sell fees on the sale. The buy line covers the units shown below it (and names the whole lot when that is more), so every column adds up to the subtotal. Open units without a current price are left out of the sell total and the P/L, with a note.
- **Security Activity.** One signed "Amount" column instead of buy and sell: − for a buy, + for a sale, net on the summary and grand total lines, on screen and in the export. The action's name stays in the export only.
- **Watchlist.** No direction column: an arrow beside the alert price shows it (the export keeps the column).
- **Tasks.** "Done" closes the task at once, without a note, and offers Undo. Notes of tasks completed earlier are kept.

## K. Transactions log (owner, 2026-12-14; amends §9.3)

- **Action filter** takes several types at once; nothing chosen = all.
- **Currency conversion:** quantity = the dollars converted, price = the rate (ILS per USD), in both directions, so quantity × price is the shekel side. The quantity and price filters use the same values.
- **Balance columns.** "Balance ₪" and "Balance $" show the cash in the row's own account right after the action, in chronological order over the whole history; filters never change them. The "Cash effect" column stays.
- **Options in the log.** The opening, closing and expiry of an option are lines of the log, with the signed contracts of the trade (− sold, + bought), price, commission, cash effect and balance, so every change of the balance has its line. They open the option's form; an option is deleted on the Options screen.

## L. Options: signs and layout (owner, 2026-12-14; amends §D.3, §D.7, §J)

- **Signs, as on the broker's screen.** Position, cost basis and market value of a sold option are negative; its cash effect is positive (the premium is received). A bought option is the opposite. P/L = market value − cost basis: QQQ −2 sold for 1,058, now −1,836.48, is −778.48.
- **Columns in the broker's order:** instrument, position, last, change %, cost basis, market value, average price, cash effect, daily P/L, P/L, then account, action, expiry and strategy. Cash effect = what the option moved in the cash so far, commissions included; the P/L of an open option leaves commissions out, as the broker does.
- **Intrinsic and extrinsic price** (owner, 2026-12-31), per share, after the last price, open options only. Intrinsic = underlying − strike for a call, strike − underlying for a put, never below 0, from the underlying's current USD price. Extrinsic = last price − intrinsic; "—" until a last price is entered. It can be negative when the manual price is older than the underlying's.
- **Colour** only on position, cash effect and P/L; cost basis and market value are plain, their minus is not a loss.
- **Time.** The opening time of a new option and the closing time default to now.

## M. Interactive Brokers statement (owner, 2026-12-16)

Import → Broker file loads a *Transaction History* CSV into an account the owner chooses (the account used last time for the same broker account is offered).

- **Rows.** Buy, Sell, Deposit, Withdrawal, Dividend, tax, fee and USD/ILS conversions. A conversion's commission is saved as a separate fee. The *FX Translations P&L* adjustment is a valuation, not cash, and is not loaded.
- **Shekel deposits.** Gross, commission and net are in the base currency, so a shekel deposit appears in dollars. When the shekels converted after it are worth the same within 2 %, it is saved as that many shekels. The preview compares the sum of all rows with the file's ending cash.
- **Already in the system.** The same file row (source hash), or the same account, date, type, security and quantity (§8.8). One existing transaction answers for one row; several executions of one order also match one transaction with their total. A probable duplicate can be ticked.
- **Error file.** Rows that cannot be loaded (sale without a holding, unknown security, option, unknown type …) go to an Excel file with the reason and what to do. It is downloaded after the import and on request. Importing the same file again loads only what is missing.
- **Sale beyond the holding.** Per security the owner chooses: by hand (default; the sales go to the error file), short sale (§N), or transferred in. A transfer is saved with the import as an opening purchase of the missing quantity, dated the day before the file's first row, with no cash effect. Its price is suggested at 10 % below the average sale price, can be changed, and is noted as an estimate.
- **What was loaded.** After an import, and for each past import, *Show the loaded transactions* opens the activity log with exactly its transactions.
- **No times in the file.** Within a day: cash, then buys, then sales. Only accounts with a USD base currency.

## N. Short sales of securities (owner, 2026-12-16)

- A SELL may be marked **short** (`transactions.is_short`, migration 008). Only such a sale may take the holding below zero; every other sale still may not exceed it (§8.2). A later BUY closes the short position; what it buys beyond that opens an ordinary holding.
- **Position.** Quantity is negative and the average is the average sale price. Market value and cost are negative, P/L = (average sale price − current price) × quantity, and P/L % is of the sale proceeds. The portfolio marks the row and offers *Close the short* instead of sell, buy and Stop Loss.
- **Reports (FIFO).** A BUY first closes the oldest short sales. The result is realised on the purchase, and its % is of the proceeds. The pairs report shows the short sale with the purchases that closed it under it, and what is still open at the current price.
- A quantity below zero without a short sale (a forced save, missing history) is a gap in the records and not a position.
- Margin, borrowing cost and dividends owed are not calculated; they are entered as fees when charged.

## O. Comparing a broker file with the system (owner, 2026-12-16)

Import → Broker file → *Compare with the system* checks the chosen file against the chosen account, for the file's period, and changes nothing.

- **Pairing**, strictest first, each transaction once: the same imported row; the same date, type, security and quantity (amount for cash); several executions against one transaction with their total; the same movement up to 5 days apart; the same day, type and security with another quantity or amount.
- **Result.** Match, different (date, quantity, price, commission, amount; both values are shown), only in the file, only in the system. Prices and amounts within half a cent are equal. Orders, opening positions and account updates are not compared, and option rows are listed as only in the file.
- **Ignoring.** A line can be ignored, and so can whole types. Both are remembered. An ignored file row is also skipped by the import; an ignored type affects the comparison only. The table exports to Excel with both sides.

## P. Meitav transactions report (owner, 2026-12-16)

The same screen loads Meitav's Excel report; the kind of file is recognised from its contents. Everything in §M and §O applies (preview, duplicates, error file, sales beyond the holding, comparison, undo).

- **What is loaded.** Purchases, sales, deposits, withdrawals, taxes, fees and interest (the last three added by the owner afterwards). Cash transfers, also between the owner's accounts, are deposits or withdrawals by their sign. A purchase or sale of dollars (number 99028) is saved as a currency conversion; without it the dollar purchases would have no money behind them. Tax entries without money are listed as "no action needed".
- **Taxes and fees.** Tax paid is a *Tax* transaction. A credit is a *Tax* with a negative amount, shown as a tax refund; the same holds for a fee paid back. The manual form accepts a negative amount for these two types too. There is no interest type: interest paid is a fee and interest received a credited fee, with "interest" in the note. The commission of a trade is part of the trade, not a transaction of its own.
- **Prices** of Israeli securities are in agorot in the file and are converted to the security's unit. Quantity × price ± commission must equal the row's amount, otherwise the row goes to the error file.
- **Security numbers.** Israeli securities are named by number and matched to the security's reference number. For an unknown number the owner chooses a security without a number, or adds a new one (a fund in shekels, no automatic price). The number is saved with the security at import, so the next file is matched without asking.
- **Account.** The file does not name it; an account whose number is in the file name is offered.
- **Balance check.** Balance before the first row + all rows, including those not loaded = the file's last shekel balance. The cash before the file may be recorded as an opening deposit, once.
- **Duplicates** are looked for in the chosen account only, since two accounts may hold equal rows. Two equal rows in one file are two transactions.

## Q. Looking at the test data in another browser (2026-12-17, development only)

Each browser keeps its own database. With the dev server running, `http://localhost:5173/?save=copy` keeps a copy of the current browser's data on the computer (`test-results/local-copy`, git-ignored, without the GitHub token), and `http://localhost:5173/?load=copy` in another browser replaces its data with that copy: at once when it is empty, otherwise after a confirmation and with an automatic snapshot of what was there. `http://test.localhost:5173/?load=copy` does the same at an address of its own, so the data the browser already has at `localhost:5173` is not touched. Neither is part of the production build.

## R. Mizrahi Tefahot securities report (owner, 2026-12-20)

The broker file screen also loads the bank's report of securities movements: an .xls file that is really a UTF-16 web page. Everything in §M and §O applies.

- **What is loaded.** Purchases and sales; the report has nothing else. Deposits, currency conversions, dividends and taxes are missing from it, so the screen says the cash balance is not right until they are entered.
- **Commission** is the sum of the three charges of a row: commission, custody/settlement and the correspondent's fee. Quantity × price ± commission must equal the row's net amount.
- **Securities** are all named by the bank's number, American ones too. For an American security without a number one is suggested by name; the owner checks it against the prices before the import. The number is then saved with the security. A foreign security cannot be created from the file.
- **Account.** The file names it as branch-account; the account part is matched to the account number.
- **Held before the file.** Every row has the quantity held after it, so the file shows what was held before it began. What the system does not hold yet can be recorded as an opening position without a cash effect; the suggested purchase price is 10 % below the price in the file. It is offered, not recorded by itself.

## S. Securities without a purchase (owner, 2026-12-20; amends §M, §P, §R and §12.2)

A sale that no purchase covers is marked **short** by every import, so it stands out and the owner handles it. If the security was bought in the past, the owner adds that purchase later (marked as held before, so cash does not change) and the sale then closes it; or chooses an assumed purchase before the import: dated 2000-01-01, 10 % below the average price of those sales, without a cash effect.

A security the file only shows as held, with no sale beyond the holding, cannot be short. When the system has no trades in it, it gets the assumed purchase, 10 % below the price of its first trade in the file, marked as an estimate in its note.
