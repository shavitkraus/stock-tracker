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
