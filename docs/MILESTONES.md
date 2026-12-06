# Milestone hand-off notes

## M0 — Foundations and risk spike (closed 2026-12-03)

Verified:
- Build and 28 unit tests pass locally and in GitHub Actions (`deploy` workflow).
- SQLite 3.54.1 on the `opfs-sahpool` VFS in a Web Worker, under the CSP, on the local production build: data survives reload; the single-tab guard and "Use here" work.
- Live responses checked on 2026-11-15: Yahoo chart (NVDA, SPY, TEVA.TA in ILA, a missing symbol → 404), Bank of Israel PublicApi and SDMX, Frankfurter, CORS on `raw.githubusercontent.com` and Frankfurter.
- On the real Pages site (owner, 2026-12-03): token, `symbols.json` write, workflow dispatch and "Update now" returned fresh prices and the BOI rate.

Not verified by Claude (owner to confirm when convenient): persistence after a full browser restart and on Chrome Android, second-tab guard on the live site.

Deviations from the spec:
- Frankfurter URL: `/v2/rates?base=USD&quotes=ILS&providers=boi` (the spec's `/v2/providers/boi/rates` returns EUR-based rates).
- "Update now" polls through the GitHub Contents API, because `raw.githubusercontent.com` caches for up to 5 minutes.
- No fallback to sql.js was needed.

## M1 — Data layer and domain engine

Delivered:
- Schema migration `001_initial.sql`: every table of §4, the views `v_transactions`, `v_holdings`, `v_cash`, `v_open_orders`, `v_open_tasks`, plus `options`, `option_strategies` and `v_options` (SPEC_ADDENDUM §D). Upgrades the M0 spike database in place.
- DB client with an exclusive transaction (no interleaving), migrations with a pre-migration OPFS snapshot (last 5 kept), in-memory SQLite for tests.
- Domain engine (`src/domain`, pure, decimal.js): cash with resets and option premiums; moving-average holdings and the integrity check; per-holding figures and totals; FIFO matching with pro-rata fees; FX conversion, rate recomputation and the manual override; order status, trailing trigger and ratchet, orphan-order adjustment; amount expressions; duplicate rule; quote unit normalisation; options naming, totals and P/L.
- Services: transactions (add, edit, delete, execute order, change order to SELL, account update, buy with stop loss, sell that cancels tasks), accounts, securities (incl. manual price and applying `quotes.json`), FX rate and override, options and strategies. Every write is one database transaction, audited, and rebuilds the derived caches of the affected accounts.

Verified:
- 118 unit tests pass (domain engine, services against in-memory SQLite, migrations, quotes script, GitHub client), including §20.1–20.13, 20.16, 20.20, 20.22 and the defaults of 20.24. Typecheck and production build are clean.
- In the browser (local production build): the database migrates to schema version 1 and keeps data across reloads. A unit test covers upgrading the M0 spike database that the live site has.
- Independent review of the engine against §8 and §20 (separate reviewer, read-only): no formula errors. It found two real bugs and several smaller issues, all fixed with tests:
  1. Editing a transaction cleared fields a form never shows (import hash, executed-order link, opening flag, order status). They are now kept on edit.
  2. Two different currency conversions on the same day counted as duplicates. Conversions and account updates now compare their own amounts.
  3. `v_holdings` purchase cost drifted from the screens on large positions; the cache now stores the exact purchase cost.
  4. A typed FX rate was replaced by a recomputed one when the form also sent the to-amount it derived from that rate.
  5. Turning the only BUY into a Stop Loss passed the quantity check and was then cancelled at once; it is now refused.
  6. Commission or other fee on cash actions, and a currency on Account Update, were accepted and silently ignored; now refused.
  7. A published quote of 0 or less was applied; it now counts as a failed update.

Open questions for the owner (not blocking):
- Custom securities with a negative market value make "% of portfolio" misleading (e.g. −200 %). Leave negative values out of the denominator?
- When a SELL that executed an order is deleted, should the order become ACTIVE again? Currently it stays EXECUTED.

Decisions taken in M1 (confirm or change):
- Options carry an **open date** (and optional time) so their premium lands in cash at the right point relative to an Account Update. The addendum did not list it.
- An option counts as expired the day **after** its expiry date (it can still trade on that day).
- Automatic price updates are not written to the audit log (they would flood it); manual price edits are.
- Settings changes are not audited (UI preferences change constantly).
- Deleting a SELL that executed an order leaves the order EXECUTED (the spec does not say otherwise).
- A security's quote currency cannot change once transactions use it, since stored prices are read in that unit.

## M2 — Core entry

Delivered:
- App shell: menu in the spec order (drawer on phones), header with the global account filter, price-status indicator (amber > 3 h, red > 24 h) and language switch, quick actions "+" on every screen, HashRouter routes, Hebrew/English with RTL/LTR flip.
- Shared UI: own table component (click-to-sort, pager above, totals row, sticky first column, remembered sort), dialogs that become full-screen sheets on phones, the delete confirmation, the security picker (name or ticker), money/price display with agorot handling.
- Screens: Settings (§9.12, replaces the M0 diagnostics page), Account Management with Account Update (§9.9), Securities Management (§9.8), Price Update with serial entry (§9.11), Transactions log (§9.3), Add/Edit Transaction form (§9.4, incl. Buy with Stop Loss, FX, orders, amount expressions).
- Prices: polling of quotes.json at start, every `quotes.pollMinutes` and on return to the tab; "Update now"; symbols.json written after every security change; Frankfurter fallback for the USD/ILS rate.
- Early import of the owner's two CSV files (SPEC_ADDENDUM §D.5): preview, the corrections of addendum B/C, owner inputs, reconciliation, one-transaction commit, undo of a whole batch (incl. restoring orders the import changed). Master list of US securities: `scripts/build-master.mjs` + weekly `master.yml`; the import uses it when available.

Verified:
- 204 unit tests (incl. the import rules on synthetic CSV, and on the real files when present locally), typecheck, production build.
- In the browser (dev build, local data only): real import of both files. Securities: 216 read → 207 imported (6 option rows excluded, 3 merged). Transactions: 69 read → 61 imported + 3 opening positions (ALAB, LIN, AVGO), 8 excluded; holdings HPE 100, ISRG 35, MMM 55; no negative holding. Selling more than held is refused with the reason; a valid sale saves with the right total and returns to the log. 360 px wide in English: no horizontal overflow.
- Independent review: 16 findings, all fixed with tests. Main ones: saved date filters froze at the day of the first change; ILS↔agorot price conversion on a currency change; ILS file prices into agorot securities in both imports; undo restores orders the import cancelled or reduced; a negative derived commission was stored as 0; past Stop Loss expiries now need a date; security edit in one transaction; symbols.json sync after security changes; a deleted account stayed in the global filter; a build-breaking dev-reload call.

Decisions taken in M2 (confirm or change):
- TASE quote symbols: only a STOCK with a plain Latin ticker gets `<TICKER>.TA`; TASE ETFs, funds and other tickers are manually priced.
- Master list: Nasdaq, NYSE (N), NYSE Arca (P), NYSE American (A); Cboe and IEX listings are skipped (outside the allowed exchanges).
- Without the master list, the 11 rows whose exchange is "USD" need the owner's choice; MSFT, SPY and IWM are corrected from a small built-in table.
- In the transactions log, "All accounts" also lists inactive accounts' history (totals elsewhere use active accounts only).
- A negative derived commission offers "adjust the price so cash matches the file" or "skip".
- Our own table component instead of TanStack Table v9, whose v8-style API is deprecated; TanStack Table stays installed but unused.

Not in M2: Excel export (needs SheetJS, M3), column reorder and visibility, backup and restore (M6), notifications (M4).

Owner to check: TESM→TSEM lands on TASE while the file also has TSEM_IS (both are loaded); NOV→NVO although NOV is itself a real ticker.

## M3 — Portfolio, Dashboard, rate, Excel export

Delivered:
- My Portfolio (§9.2): every column of the spec incl. reference no. and the nearest-expiry active Stop Loss (count badge when several; amber when expiring within 5 days, red price when triggered); totals rows in ILS and USD (per-currency subtotals when no rate is known); header strip with cash ₪/$, combined totals and the rate; search that never changes totals; row actions Sell (full quantity, cancels the open tasks if the position closes), Buy more, Add Stop Loss, open security (Add task waits for M4); open options section when options exist.
- Dashboard (§9.1): value, holdings value, unrealised P/L and %, cash ₪/$, rate cards; allocation donut by ticker (slices under 2 % grouped as "Other") with an accessible legend; cash by account; Stop Loss orders expiring within 5 days or triggered. Tasks and watchlist sections say "M4".
- Both screens read one shared computation (`usePortfolio`), so they show identical figures (§20.15).
- Rate display with date, "manual" badge, edit button and "back to automatic" (§5.1).
- Excel export (§10) on My Portfolio, options, Dashboard cash, Transactions, Securities, Accounts and Price Update: real number and date cells, column widths, frozen header row, right-to-left sheet in Hebrew, totals rows, translated labels instead of codes, all filtered rows in on-screen order. SheetJS 0.20.3 from the SheetJS CDN (the npm registry copy is outdated); its free edition cannot freeze panes, so the app adds the pane to the sheet XML itself.

Verified:
- 220 unit tests, typecheck, production build.
- In the browser (dev build, the owner's two files re-imported locally): My Portfolio and Dashboard show the same figures (₪133,833.93 / $41,078.56; P/L −2.94 %); totals add up; ILS = USD × rate. Each Excel file was opened in the page and checked: dates and numbers are real cells, totals rows present. Sell opens the form with account, security and the full quantity. 360 px wide in Hebrew and English: no horizontal overflow.

- Independent review: 10 findings, fixed except one noted below. Main ones: the rate dialog stayed open after Save and after "back to automatic"; My Portfolio's Stop Loss column could show an order already past expiry (now matches the Dashboard); the Dashboard cash export was not rounded to 2 dp; whole quantities showed as "10." in Excel; the transaction form opened from an inactive account's holding showed another account; option premiums are signed (negative when written) with a section total, and options past expiry are no longer listed as open; totals rows stay visible when the search matches nothing; prices export at 6 decimals; a manual rate's date is its day in Israel. A broken date check in the table export (dates written as text) was also found and fixed.
- Not changed: in the totals rows, purchase cost includes holdings without a price while value and P/L leave them out (the on-screen note says so).
- `npm audit`: 6 findings (1 critical in cross-spawn, 5 moderate: glob, minimatch, terser, workbox-build, vite-plugin-pwa), all in build-time tools; none come from SheetJS and none ship to the site. Not fixed (needs the owner's approval; part of it is a major version of vite-plugin-pwa).

Decisions taken in M3 (confirm or change):
- In the transactions log the trade time is now its own column (so the date exports as a real Excel date).
- Currency conversions and account updates export their two legs as text in the cash-effect column.
- The Dashboard's Stop Loss list leaves out orders already past their expiry.
- "Other" in the donut groups slices under 2 % only when there are at least two of them.

## M4 — Orders, Watchlist, Tasks, Reminders

Delivered:
- Stop Loss screen (§9.5): active, executed and cancelled orders with stop price, current price, distance %, expiry; red when past or within 5 days of expiry, amber when triggered. Add, edit, delete, and Execute (confirm dialog with sale date and commission, default the last commission used), which records the sale and closes the order.
- Watchlist (§9.6): security, date added, optional alert price and direction (default: ABOVE when the alert is above the current price, otherwise BELOW), notes; reached alerts highlighted green; filters (search, notes, date range, reached only); add a task from a row.
- Tasks (§9.7): per security, optional account, due date, description; Mark done needs a note; completed tasks in their own popup with Reopen; overdue in red.
- Reminders (§7.9): computed on open and every 15 minutes — tasks due, orders triggered or expiring within 5 days, watchlist alerts reached. Menu badges, a bell with a notification centre, and browser notifications with the owner's permission (only while the app is open; each once per session).
- Dashboard: tasks-due and reached-alerts lists replace the M4 placeholders. My Portfolio "Add task" and Securities "Add task" / "Add to watchlist" lead to the new forms.
- Excel export on all three new screens, with a currency column next to the prices.

Verified:
- 261 unit tests, typecheck, production build.
- In the browser (dev build, the owner's files re-imported locally): Stop Loss rows and colours (HPE expiring, ISRG triggered, badge 3); a watchlist item persists across reload and turns green when its alert is reached (badge and bell update); a task added from My Portfolio returns there, Mark done removes it from the bell; Execute of HPE recorded the sale and HPE left the portfolio. 360 px wide in Hebrew and English: no horizontal overflow.
- Independent review: fixed — the Execute dialog had no commission; the direction shown for an alert without a stored direction did not match the alert check; changing the alert price kept a direction that no longer matched; reminders counted inactive accounts and orders already past expiry; one order both triggered and expiring counted twice in the badge; service validation errors were thrown outside the promise; the price exports had no currency column.

Decisions taken in M4 (confirm or change):
- Execute is not offered for an order already past its expiry; Delete is offered on executed orders too.
- Tasks are not tied to a holding (owner decision): a sale that closes a position no longer cancels the security's tasks (this removes the M3 behaviour of Sell from My Portfolio). The sale still closes the position's Stop Loss orders, as before. Completed tasks show their status (Done or Cancelled) and the closing date, shown as "Closed on".
- A just-saved row stays visible even when the filters would hide it, until a filter changes.
- The Tasks account filter is strict (tasks without an account show only under "All accounts"); reminders always count tasks without an account.
- The Watchlist opens filtered to the last month (as the other screens); older items need the date filter cleared.

Not in M4: the Playwright end-to-end test asked by §9.6 (planned with the rest of the e2e suite in M8).

Open points:
- The local dev database was found empty twice during M4 (the browser storage folder was recreated fresh). No app code deletes it and it could not be reproduced; most likely the browser pane's storage was cleared from outside. Owner to confirm on the live site that data survives closing and reopening the browser.
- During M4 an agent ran `npx eslint`, which downloaded eslint into the global npx cache; nothing in the project changed.
- `npm audit`: same 6 build-time findings as in M3, not fixed.

## M5 — Reports

Delivered:
- Reports screen (§9.10) with two tabs; securities only, options stay on the options screen (owner, SPEC_ADDENDUM D.5).
- (a) Security Activity: every buy and sell, grouped by security (in account blocks, since positions are per account), each row with the running position after it: quantity held, moving-average cost (the same step as My Portfolio), invested, unrealised P/L and % at today's price; sells show realised P/L by FIFO. Summary per security: bought, sold, fees, realised, unrealised, total P/L and %. Grand totals per currency. Sales with no matching buy are marked visibly and left out of realised P/L.
- (b) Buy–Sell Pairs: each buy lot in a bordered block with its FIFO-matched sells indented beneath it, open remainder marked "open", alternating shading; subtotal per account and security, plus a combined subtotal per security in "security first" order; grand totals per currency and converted to ₪ and $ with the rate and its date shown. Columns: cost of units sold, cost of open units, proceeds, realised P/L and %, buy and sell fees, net P/L, unrealised P/L of open units. Columns reorder by drag and drop (also by keyboard), saved; the first column stays fixed when the table scrolls sideways.
- Filters: account (follows the global filter until changed on the screen), securities, ticker, date range; the last filter is restored. Excel export of both reports keeps the grouping (outline levels in the pairs report) and the on-screen column order.

Verified:
- 302 unit tests (incl. §20.5–20.6 figures, realised P/L equal in both reports for the same filters, every pairs column adds up to its subtotal), typecheck, production build.
- In the browser (dev build, the owner's files re-imported locally): figures checked by hand (GOOGL realised −1,894.80 in both reports; MMM unrealised 408.65; ₪ total = $ total × 3.27); 360 px wide in Hebrew and English: no page overflow, the pairs labels stay visible while scrolling.
- Independent review: 14 findings, fixed. Main ones: a saved date range froze its end at the day the other end was changed — this affected Transactions, Tasks, Watchlist and Price Update too, fixed in the shared filter ("today" is stored as a marker); saved accounts or securities that were deleted emptied the reports; the activity summary left out accounts with no action in the range; unmatched sales looked like a zero result; the converted totals did not show the rate; quadratic running-position computation; tab and table accessibility.

Decisions taken in M5 (confirm or change):
- Date range: a pair (and a sell row in report a) counts in the period of its sale date; an open remainder shows if bought by the end date, in the quantity held then, valued at today's price. FIFO always runs over the full history.
- Realised P/L is gross (before fees); fees are separate columns and net P/L subtracts them (§8.7).
- Report (a) orders rows in account blocks within a security instead of interleaving accounts by date.
- The pairs report's page size counts groups, not lines.

Open points:
- The local dev database was found empty again; this time the storage was created at the moment the browser pane was reopened after the app had closed it. The pane gets fresh storage when it restarts; not an app fault. Owner to confirm persistence on the live site.
- Agents ran read-only shell commands (cat, ls, grep) and one `sed -i` on their own new file outside the approved list; one tried a Python edit of a shared file, which was blocked. Nothing was installed or downloaded.
- §20.14: once an account is chosen on a screen, later global-filter changes don't reach that screen (same on Stop Loss, Transactions, Tasks). Awaiting the owner's decision.

## Options and strategies (SPEC_ADDENDUM D, between M5 and M6)

Delivered:
- Options screen: generated names (`HPE Jan15'27 76 C`), signed quantity, total (qty × price × 100), delta, IV, expiry, strategy link, state (an open option past its expiry is marked with an icon and text), close date and price, realised P/L, commissions, notes; totals row; filters for expiry range, underlying, type, side and state (default "not expired"); global account filter; Excel export.
- Option form with live name, signed quantity and total; whole contracts only; expiry not before the open date; a closed or expired option's close price stays editable and P/L is recomputed.
- Close: the opposite action for the whole quantity, with date (open date to the earlier of expiry and today), price, commission and a P/L preview.
- Automatic expiry (D.2): open options past their expiry close at 0 on the expiry date — at app start, when the Israel date changes, and immediately when an option is saved with a past expiry. One run at a time; a failure shows a warning on the Options screen.
- Strategies: list, create, rename, delete (linked options are unlinked, each in the audit log), and a strategy screen with its options and total P/L.
- My Portfolio's option names link to the option form.

Verified:
- 343 unit tests, typecheck, production build.
- In the browser (dev build, local test data): sold 2 HPE calls at $2.50 → total −$500; closed at $1.00 → P/L $297.40; an MMM put past expiry closed at 0 automatically after reload (P/L $298.70); a bought call saved with a past expiry closed at once (P/L −$401.30); invalid dates and fractional contracts refused with messages; 360 px: no page overflow on the list, form, edit and strategies screens.
- Independent review: 14 findings, 13 fixed. Main ones: an option saved with a past expiry stayed open until the next day; expiry before the open date was accepted and later produced an invalid record; a form opened before an automatic expiry could silently reopen the option on save; close dates after expiry were accepted; strategy and account names were not isolated in RTL text; fractional contracts were accepted. Not changed: the shared date filter keeps only its "to" end rolling with today; for the expiry filter a rolling "from today" would be more useful.

Decisions (confirm or change):
- Menu: "Options" right after "Stop Loss".
- The Options screen follows the global account filter with no per-screen choice; strategy screens show options from every account (stated on screen).
- "Expired / not expired" is decided by the expiry date (expired = the day after the expiry date), not by whether the option was closed.
- The suggested close commission is the last commission entered on an option.
- A closed option cannot be reopened; its close fields can be edited.

Also in this change: the nested `<label>` around the search box on Stop Loss and both reports was removed (accessibility).

### Strategy catalogue (owner request, 2026-12-05)

Delivered (screens and data; the catalogue content and its texts are a separate change):
- Migration 002: `option_strategies.catalog_key` (unique when set, partial index) and `visible` (default 1).
- At app start, after the data loads, `syncStrategyCatalog` adds a visible row for every catalogue entry that has none; a row of the owner's with the same name (case ignored) gets the key instead of a duplicate. Existing rows are never renamed; nothing is written when nothing is missing. Audited like other writes.
- Catalogue strategies cannot be renamed or deleted (the service refuses with a translated message; the UI does not offer it): hide them instead. Notes can be edited on every strategy.
- Strategies screen: levels (grid of columns on wide screens, stacked on phones) → groups → strategies, then "My strategies". Each shows its name coloured by outlook plus an outlook icon, a "show" checkbox saved at once, a notes mark, and its option count and realised P/L. Filters: search (name and notes), level (or only my strategies), outlook, "show hidden too" (default off). Show all / hide all per group.
- Strategy screen: outlook, risk and level tags, summary, legs, payoff diagram at expiry (SVG: green profit, red loss, zero line, strikes, breakevens, axis labels; aria-label summary and a hidden table of key values; a note instead for calendar and diagonal spreads), editable notes, "show in list", options and totals.
- Option form: the strategy list shows visible strategies grouped (my strategies first, then by level), plus the option's own strategy when hidden, marked "(hidden)".

Decisions (confirm or change):
- A row whose key is no longer in the catalogue is treated as the owner's own (can be renamed and deleted), and the sync may re-link it by name.
- When the sync links a strategy of the owner's to a built-in one, the Strategies screen says so once (setting `strategies.linkedNotice`) until dismissed.
- Risk tags: limited / large (bounded only because the price stops at 0) / unlimited. Max loss is shown as a signed P/L (e.g. -$280) everywhere: worked example, diagram text, "at price 0" note.
- Strategies hidden from the list stay in place, marked "Hidden", until the filters change or the page is left.
- "Show all / hide all" applies to the strategies currently shown in that group (after the filters).
- The strategies list no longer has the Excel export of the old table.
