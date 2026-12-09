# Design plan — "Two-currency ledger" (draft for owner approval, 2026-12-07)

## Subject, audience, job
- Subject: a private investment ledger for an Israeli investor with several broker accounts
  (IBI, Interactive Brokers), money in both ₪ and $, stocks and options.
- Audience: the owner, every day, on a desktop and on a phone. Hebrew first, English second.
- Primary job: see at a glance what I own, what it is worth in ₪ and $, and record a trade fast.

## What makes it this app and not any dashboard
1. **Currency is colour.** Every amount carries its currency colour: ₪ in indigo, $ in ochre.
   The same two colours mark cash rows, currency filters and the rate box. Dual currency is the
   defining trait of this product, so colour carries it rather than decorating.
2. **Accounts keep their own colour** (already stored per account): a 3 px stripe at the start
   edge of rows, chips and the account filter, so a mixed list reads by account at a glance.
3. **Gain and loss** use a calm pine green and a brick red, never neon, always with a sign (+/−)
   and arrow so colour is never the only signal.
4. Boldness in one place: the dashboard opens with the portfolio's total in large tabular
   figures, ₪ and $ side by side with the rate between them. Everything else is quiet.

## Colour tokens
| Name | Hex | Use |
|---|---|---|
| Ink | `#0E2F3A` | sidebar, header text, primary headings |
| Mist | `#F2F5F6` | workspace background |
| Petrol | `#0B6E7A` | primary actions, active navigation, focus ring |
| Shekel indigo | `#4338CA` | ₪ amounts and markers |
| Dollar ochre | `#A16207` | $ amounts and markers |
| Pine (gain) | `#15803D` | positive change |
| Brick (loss) | `#B42318` | negative change, destructive actions |
| Amber (stale) | `#B45309` on `#FEF3C7` | stale prices, warnings |

Surfaces are white on Mist with one hairline border (`#DCE3E6`); shadows only on things that float
(menus, dialogs, the rate box the owner asked to be raised).

## Type
- **IBM Plex Sans Hebrew** for Hebrew and **IBM Plex Sans** for Latin: one family designed together,
  serious without being cold, with tabular figures for every number column.
- Scale (1.25): 12 · 14 · 16 · 20 · 25 · 31 · 39 px. Body 14 px on desktop, 16 px on phone.
- Weights: 400 body, 500 labels and table headers, 600 headings, 600 tabular for the hero total.
- No all-caps labels; Hebrew has no case and English follows sentence case.

## Layout
Desktop (≥ 1024 px): ink sidebar at the start edge with navigation in labelled groups; slim top bar.
```
┌───────────────┬───────────────────────────────────────────────┐
│ תיק ניירות ערך │  לוח בקרה            [כל החשבונות ▾] 🔔  English │
│ ┌───────────┐ │───────────────────────────────────────────────│
│ │1$ = 3.29 ₪│ │  ₪84,717.70        1$ = 3.291 ₪      $25,742.24 │
│ └───────────┘ │  שווי התיק          +1.2% היום                  │
│ סקירה         │───────────────────────────────────────────────│
│  לוח בקרה     │  [accounts strip]  [allocation]  [open orders] │
│  התיק שלי     │                                               │
│ מסחר          │  table rows with account stripe ▌             │
│  פעולות …     │                                               │
│ רשומות / מערכת│                                               │
└───────────────┴───────────────────────────────────────────────┘
```
Tablet (768–1023 px): the sidebar collapses to an icon rail with labels on hover/focus.

Phone (< 768 px): top bar with title and rate box; bottom tab bar with the four daily screens
(לוח בקרה, התיק שלי, פעולות, אופציות) and "עוד" for the rest; the + button sits above the tab bar.
Tables keep horizontal scroll with the first column (security / account) pinned.
```
┌──────────────────────┐
│ ☰ תיק ניירות ערך  🔔 │
│   [1$ = 3.291 ₪]     │
│──────────────────────│
│  ₪84,717.70          │
│  $25,742.24          │
│  …                   │
│                  (+) │
│ לוח │ תיק │ פעולות │ אופציות │ עוד │
└──────────────────────┘
```
Alignment: text follows reading direction (start-aligned); numbers in tables are end-aligned and
tabular so digits line up.

## Principles
- Colour encodes meaning (currency, account, gain/loss, staleness); nothing is coloured for decoration.
- One raised element (the rate box) and floating layers have shadows; everything else is flat.
- Every screen works with one thumb on a phone: 44 px targets, primary actions within reach.
- Visible keyboard focus, reduced motion respected, contrast AA for all text.

## Review against generic defaults (what changed)
- First draft had a near-black sidebar with a single bright accent — a common default. Changed to a
  petrol-ink sidebar and moved colour into meaning (currency, account) instead of one accent.
- First draft put every dashboard figure in identical rounded stat cards. Changed to one hero
  ledger line for the total and a flat, divided strip for the rest.
