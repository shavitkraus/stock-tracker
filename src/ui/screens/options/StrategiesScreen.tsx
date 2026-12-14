// Strategies (SPEC_ADDENDUM §D.4 and §I): small cards, about six on a desktop screen. The owner's
// own strategies first, then the built-in catalogue by level. A card shows the name coloured by
// outlook (with an icon), the start of the explanation, the payoff sketch or the legs, a "show"
// switch saved at once, a notes mark, and the option count and realised P/L. A click opens the full
// description in a popup.
// Filters: text, level, outlook, "show hidden too". The owner's own strategies can be created,
// edited and deleted (linked options stay and lose the link); catalogue ones are hidden instead.
import { ArrowLeft, ArrowRight, Pencil, Plus, Search, StickyNote, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { STRATEGY_LEVELS, type StrategyBias } from '../../../domain/strategyCatalog';
import type { OptionStrategy } from '../../../domain/types';
import { useQuery } from '@tanstack/react-query';
import { deleteStrategy, dismissStrategyLinkNotice, setStrategiesVisible, STRATEGY_LINK_NOTICE, strategyLinkNotice } from '../../../services/options';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { useUi } from '../../app/uiStore';
import { useConfirm } from '../../components/Dialog';
import { Alert, Button, Checkbox, Field, IconButton, Input, Ltr, ScreenHeader, Select, cx } from '../../components/ui';
import { describeError } from '../../errors';
import { BIAS_STYLE, BiasIcon, useCatalogText } from './catalogText';
import { strategyRows } from './optionRows';
import { PlMoney } from './PlMoney';
import { LegLine, PayoffSketch } from './StrategyAbout';
import { StrategyDialog } from './StrategyDialog';
import { StrategyPopup } from './StrategyPopup';
import {
  buildStrategyList,
  catalogEntryOf,
  defaultStrategyListFilters,
  groupToggleIds,
  strategyBias,
  STRATEGY_BIASES,
  type StrategyListFilters,
  type StrategyListItem,
} from './strategyList';

/** Asks for confirmation (stating what happens to the linked options), then deletes. */
export function useDeleteStrategy() {
  const { t } = useTranslation('options');
  const confirm = useConfirm();
  const write = useWrite();
  async function remove(strategy: OptionStrategy, linked: number): Promise<number | undefined> {
    const ok = await confirm({
      message: (
        <>
          <p>{t('strategies.delete.message')}</p>
          <p className="mt-1">
            <Ltr className="font-medium">{strategy.name}</Ltr>
          </p>
          <p className="mt-1">{linked > 0 ? t('strategies.delete.linked', { count: linked }) : t('strategies.delete.none')}</p>
          <p className="mt-1 text-slate-500">{t('common:confirm.irreversible')}</p>
        </>
      ),
      confirmLabel: t('common:action.delete'),
      danger: true,
    });
    if (!ok) return undefined;
    return write.run((env) => deleteStrategy(env, strategy.id));
  }
  return { remove, error: write.error, setError: write.setError };
}

const CARD_GRID = 'grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3';
/** Legs shown on a card; the popup lists them all. */
const MAX_CARD_LEGS = 4;
const CARD_EDGE: Record<StrategyBias, string> = {
  BULLISH: 'border-t-emerald-500',
  BEARISH: 'border-t-red-500',
  NEUTRAL: 'border-t-slate-400',
  VOLATILITY: 'border-t-purple-500',
  INCOME: 'border-t-petrol-500',
};

// Kept for the session, so coming back from a strategy keeps the filters.
let lastFilters: StrategyListFilters = defaultStrategyListFilters();

export function StrategiesScreen() {
  const { t } = useTranslation('options');
  const data = useAppData();
  const navigate = useNavigate();
  const dir = useUi((s) => (s.language === 'he' ? 'rtl' : 'ltr'));
  const text = useCatalogText();
  const { remove, error, setError } = useDeleteStrategy();
  const toggle = useWrite();
  const [editing, setEditing] = useState<OptionStrategy | 'new' | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [deleted, setDeleted] = useState<number | null>(null);
  const [filters, setFiltersState] = useState<StrategyListFilters>(lastFilters);
  // Strategies hidden during this visit stay in place (marked "Hidden") until the filters change.
  const [kept, setKept] = useState<ReadonlySet<number>>(new Set());
  const [announcement, setAnnouncement] = useState('');
  const setFilters = (p: Partial<StrategyListFilters>) => {
    setKept(new Set());
    setFiltersState((prev) => {
      lastFilters = { ...prev, ...p };
      return lastFilters;
    });
  };
  const today = nowInJerusalem().date;
  const env = useEnv();
  const notice = useQuery({ queryKey: ['setting', STRATEGY_LINK_NOTICE], queryFn: () => strategyLinkNotice(env.db) });
  const dismiss = useWrite();

  const rows = useMemo(() => (data ? strategyRows(data.strategies, data.options, data.securityMap, today) : []), [data, today]);

  if (!data) return <p>{t('common:common.loading')}</p>;
  // The search also matches the level, group and outlook names in the current language.
  const model = buildStrategyList(rows, filters, {
    keep: kept,
    labels: (e) => [text.level(e.level), text.group(e.group), text.bias(e.bias)],
  });
  const opened = openId === null ? undefined : data.strategyMap.get(openId);
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;
  /**
   * Saves at once. The checkbox is never disabled (that would drop keyboard focus); a click while
   * a save runs is ignored. The result is announced in the polite status region.
   */
  const setVisible = (ids: number[], visible: boolean, message: string) => {
    if (!ids.length || toggle.busy) return;
    if (!visible) setKept((prev) => new Set([...prev, ...ids]));
    void toggle.run((e) => setStrategiesVisible(e, ids, visible)).then((n) => {
      if (n !== undefined) setAnnouncement(message);
    });
  };
  const hasCustom = data.strategies.some((s) => catalogEntryOf(s) === null);
  const filtered = filters.search !== '' || filters.level !== 'ALL' || filters.bias !== 'ALL' || filters.showHidden;

  const card = (it: StrategyListItem) => {
    const s = it.row.strategy;
    const bias = strategyBias(s);
    const summary = it.entry ? text.summary(it.entry.key) : s.summary;
    // The name's button covers the whole card (after:inset-0); the other controls sit above it.
    // A hidden row: a "Hidden" badge and muted slate text (well above 4.5:1 on white), never
    // opacity on the coloured name.
    return (
      <li
        key={s.id}
        className={cx(
          'relative flex h-44 min-w-0 flex-col gap-1 rounded-lg border border-line border-t-4 bg-white p-3 transition-colors hover:bg-mist/60',
          s.visible && bias ? CARD_EDGE[bias] : 'border-t-slate-300',
        )}
        data-testid={`strategy-item-${s.id}`}
      >
        <div className="flex min-w-0 items-start gap-1.5">
          <h3 className="min-w-0 flex-1 py-1">
            <button
              type="button"
              className={cx(
                'inline-flex max-w-full min-w-0 items-center gap-1.5 text-start font-semibold after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-petrol',
                !s.visible ? 'text-slate-600' : bias ? BIAS_STYLE[bias].text : 'text-petrol-700',
              )}
              onClick={() => setOpenId(s.id)}
              title={s.name}
              aria-haspopup="dialog"
              data-testid={`strategy-link-${s.id}`}
            >
              {bias && <BiasIcon bias={bias} label={text.bias(bias)} />}
              <Ltr className="truncate">{s.name}</Ltr>
            </button>
          </h3>
          {s.notes && (
            <span className="inline-flex py-1.5 text-amber-600" title={t('strategies.list.hasNotes')}>
              <StickyNote className="size-4" aria-hidden="true" />
              <span className="sr-only">{t('strategies.list.hasNotes')}</span>
            </span>
          )}
          <label className="relative z-10 -my-1.5 -me-2 flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center" title={t('strategies.list.show')}>
            <input
              type="checkbox"
              className="size-4 accent-petrol"
              checked={s.visible}
              onChange={(e) =>
                setVisible(
                  [s.id],
                  e.target.checked,
                  e.target.checked ? t('strategies.list.announceShown', { name: s.name }) : t('strategies.list.announceHidden', { name: s.name }),
                )
              }
              aria-label={t('strategies.list.showAria', { name: s.name })}
              data-testid={`strategy-visible-${s.id}`}
            />
          </label>
        </div>
        <div className="flex min-h-0 flex-1 items-start gap-3 overflow-hidden text-xs leading-4.5 text-slate-700">
          <p className="line-clamp-4 min-w-0 flex-1 break-words">{summary || <span className="text-slate-500">{t('strategies.list.noSummary')}</span>}</p>
          {it.entry ? (
            <PayoffSketch entry={it.entry} className="mt-1 h-auto w-28 shrink-0" />
          ) : (
            s.legs.length > 0 && (
              <ul className="max-w-[45%] shrink-0">
                {s.legs.slice(0, MAX_CARD_LEGS).map((l, i) => (
                  <li key={i}>
                    <LegLine leg={l} />
                  </li>
                ))}
                {s.legs.length > MAX_CARD_LEGS && <li className="text-slate-500">+{s.legs.length - MAX_CARD_LEGS}</li>}
              </ul>
            )
          )}
        </div>
        <div className="flex min-h-7 flex-wrap items-center gap-x-2 text-xs text-slate-600">
          {it.entry && <span>{text.group(it.entry.group)}</span>}
          {!s.visible && (
            <span className="rounded border border-slate-300 bg-slate-100 px-1.5 font-medium text-slate-800" data-testid={`strategy-hidden-${s.id}`}>
              {t('strategies.list.hidden')}
            </span>
          )}
          {it.row.optionCount > 0 && (
            <span className="inline-flex items-center gap-2 font-medium text-slate-800" data-testid={`strategy-figures-${s.id}`}>
              <span>{t('strategies.list.optionCount', { count: it.row.optionCount })}</span>
              {it.row.totals.closedCount > 0 && <PlMoney value={it.row.totals.realisedPl} />}
            </span>
          )}
          {!it.entry && (
            <span className="relative z-10 ms-auto -mb-2 inline-flex shrink-0">
              <IconButton
                label={t('action.edit')}
                onClick={() => {
                  setDeleted(null);
                  setEditing(s);
                }}
                data-testid={`strategy-edit-${s.id}`}
              >
                <Pencil className="size-4" />
              </IconButton>
              <IconButton
                label={t('action.delete')}
                onClick={() =>
                  void remove(s, it.row.optionCount).then((n) => {
                    if (n !== undefined) setDeleted(n);
                  })
                }
                data-testid={`strategy-delete-${s.id}`}
              >
                <Trash2 className="size-4 text-loss" />
              </IconButton>
            </span>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ScreenHeader title={t('strategies.title')}>
        <Button onClick={() => navigate('/options')} data-testid="strategies-back">
          <BackIcon className="size-4" />
          {t('strategies.back')}
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            setDeleted(null);
            setEditing('new');
          }}
          data-testid="strategies-add"
        >
          <Plus className="size-4" />
          {t('strategies.add')}
        </Button>
      </ScreenHeader>
      <div role="status" aria-live="polite" className="sr-only" data-testid="strategies-announce">
        {announcement}
      </div>

      {(notice.data?.length ?? 0) > 0 && (
        <Alert kind="info">
          <span className="flex flex-wrap items-start justify-between gap-2" data-testid="strategies-linked-notice">
            <span>
              {t('strategies.list.linkedNotice')}{' '}
              {notice.data!.map((n, i) => (
                <span key={n}>
                  {i > 0 && ', '}
                  <Ltr className="font-medium">{n}</Ltr>
                </span>
              ))}
            </span>
            <button type="button" className="text-xs underline" disabled={dismiss.busy} onClick={() => void dismiss.run((e) => dismissStrategyLinkNotice(e))}>
              {t('strategies.list.linkedDismiss')}
            </button>
          </span>
        </Alert>
      )}

      <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap" data-testid="strategies-filters">
        <Field label={t('strategies.filter.search')} className="lg:w-64">
          {(p) => (
            <div className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <Input
                {...p}
                type="search"
                className="ps-8"
                value={filters.search}
                placeholder={t('strategies.filter.searchPlaceholder')}
                onChange={(e) => setFilters({ search: e.target.value })}
                data-testid="strategies-search"
              />
            </div>
          )}
        </Field>
        <Field label={t('strategies.filter.level')} className="lg:w-48">
          {(p) => (
            <Select {...p} value={filters.level} onChange={(e) => setFilters({ level: e.target.value as StrategyListFilters['level'] })} data-testid="strategies-level">
              <option value="ALL">{t('strategies.filter.levelAll')}</option>
              {STRATEGY_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {text.level(l)}
                </option>
              ))}
              <option value="CUSTOM">{t('strategies.filter.levelCustom')}</option>
            </Select>
          )}
        </Field>
        <Field label={t('strategies.filter.bias')} className="lg:w-48">
          {(p) => (
            <Select {...p} value={filters.bias} onChange={(e) => setFilters({ bias: e.target.value as StrategyListFilters['bias'] })} data-testid="strategies-bias">
              <option value="ALL">{t('strategies.filter.biasAll')}</option>
              {STRATEGY_BIASES.map((b) => (
                <option key={b} value={b}>
                  {text.bias(b)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Checkbox
            label={t('strategies.filter.showHidden')}
            checked={filters.showHidden}
            onChange={(e) => setFilters({ showHidden: e.target.checked })}
            data-testid="strategies-show-hidden"
          />
          {filtered && (
            <Button variant="ghost" onClick={() => setFilters(defaultStrategyListFilters())} data-testid="strategies-reset">
              {t('strategies.filter.reset')}
            </Button>
          )}
        </div>
      </div>

      {error !== null && (
        <Alert kind="error">
          <span className="flex items-start justify-between gap-2">
            <span>
              {t('deleteFailed')}: {describeError(error, t).message}
            </span>
            <button type="button" className="text-xs underline" onClick={() => setError(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}
      {toggle.error !== null && (
        <Alert kind="error">
          <span className="flex items-start justify-between gap-2">
            <span>
              {t('strategies.list.toggleFailed')}: {describeError(toggle.error, t).message}
            </span>
            <button type="button" className="text-xs underline" onClick={() => toggle.setError(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}
      {deleted !== null && (
        <Alert kind="success">
          <span className="flex items-start justify-between gap-2">
            <span data-testid="strategy-deleted">{deleted === 0 ? t('strategies.deletedNone') : t('strategies.deleted', { count: deleted })}</span>
            <button type="button" className="text-xs underline" onClick={() => setDeleted(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}

      {model.shown === 0 && <Alert kind="info">{t('strategies.list.empty')}</Alert>}
      {model.hiddenOut > 0 && (
        <p className="text-xs text-slate-600" data-testid="strategies-hidden-out">
          {t('strategies.list.hiddenOut', { count: model.hiddenOut })}
        </p>
      )}

      {(model.custom.length > 0 || (!hasCustom && filters.level === 'CUSTOM')) && (
        <section className="min-w-0" aria-labelledby="strategies-custom" data-testid="strategies-custom">
          <h2 id="strategies-custom" className="mb-2 text-base font-semibold text-slate-900">
            {t('strategies.list.custom')}
          </h2>
          {model.custom.length > 0 ? <ul className={CARD_GRID}>{model.custom.map(card)}</ul> : <p className="text-sm text-slate-600">{t('strategies.list.customEmpty')}</p>}
        </section>
      )}

      {model.levels.map((lv) => {
        const items = lv.groups.flatMap((g) => g.items);
        const name = text.level(lv.level);
        const toShow = groupToggleIds(items, true);
        const toHide = groupToggleIds(items, false);
        return (
          <section key={lv.level} className="min-w-0" aria-labelledby={`level-${lv.level}`} data-testid={`strategies-level-${lv.level}`}>
            <div className="mb-1 flex flex-wrap items-center gap-x-2">
              <h2 id={`level-${lv.level}`} className="text-base font-semibold text-slate-900">
                {name}
              </h2>
              {/* Both buttons stay rendered (and enabled) so keyboard focus is not lost after a click. */}
              <Button
                variant="ghost"
                size="sm"
                className="text-xs"
                aria-label={t('strategies.list.groupShowAllAria', { group: name })}
                onClick={() => setVisible(toShow, true, t('strategies.list.announceGroupShown', { count: toShow.length, group: name }))}
              >
                {t('strategies.list.groupShowAll')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-xs"
                aria-label={t('strategies.list.groupHideAllAria', { group: name })}
                onClick={() => setVisible(toHide, false, t('strategies.list.announceGroupHidden', { count: toHide.length, group: name }))}
              >
                {t('strategies.list.groupHideAll')}
              </Button>
            </div>
            <ul className={CARD_GRID}>{items.map(card)}</ul>
          </section>
        );
      })}

      {opened && (
        <StrategyPopup
          strategy={opened}
          onClose={() => setOpenId(null)}
          onEdit={() => {
            setOpenId(null);
            setDeleted(null);
            setEditing(opened);
          }}
        />
      )}
      {editing !== null && (
        <StrategyDialog strategy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => setEditing(null)} />
      )}
    </div>
  );
}
