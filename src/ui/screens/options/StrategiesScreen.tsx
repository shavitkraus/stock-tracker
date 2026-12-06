// Strategies (SPEC_ADDENDUM §D.4, catalogue added 2026-12-05): the built-in catalogue grouped by
// level and group, then the owner's own strategies. Each shows its name coloured by outlook (with
// an icon), a "show" switch saved at once, a notes mark, and its option count and realised P/L.
// Filters: text, level, outlook, "show hidden too". The owner's own strategies can be created,
// renamed and deleted (linked options stay and lose the link); catalogue ones are hidden instead.
import { ArrowLeft, ArrowRight, Pencil, Plus, Search, StickyNote, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { STRATEGY_LEVELS } from '../../../domain/strategyCatalog';
import type { OptionStrategy } from '../../../domain/types';
import { useQuery } from '@tanstack/react-query';
import { deleteStrategy, dismissStrategyLinkNotice, setStrategiesVisible, STRATEGY_LINK_NOTICE, strategyLinkNotice } from '../../../services/options';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { useUi } from '../../app/uiStore';
import { useConfirm } from '../../components/Dialog';
import { Alert, Button, Card, Checkbox, Field, IconButton, Input, Ltr, ScreenHeader, Select, cx } from '../../components/ui';
import { describeError } from '../../errors';
import { BIAS_STYLE, BiasIcon, useCatalogText } from './catalogText';
import { strategyRows } from './optionRows';
import { PlMoney } from './PlMoney';
import { StrategyDialog } from './StrategyDialog';
import {
  buildStrategyList,
  catalogEntryOf,
  defaultStrategyListFilters,
  groupToggleIds,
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

  const item = (it: StrategyListItem) => {
    const s = it.row.strategy;
    const style = it.entry ? BIAS_STYLE[it.entry.bias] : null;
    // A hidden row: a "Hidden" badge and muted slate text (well above 4.5:1 on white), never
    // opacity on the coloured name.
    return (
      <li key={s.id} className="flex min-w-0 items-center gap-1 border-b border-slate-100 last:border-b-0" data-testid={`strategy-item-${s.id}`}>
        <label className="flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center" title={t('strategies.list.show')}>
          <input
            type="checkbox"
            className="size-4 accent-blue-600"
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
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 py-1">
          <Link
            to={`/options/strategies/${s.id}`}
            className={cx(
              'inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline',
              !s.visible ? 'text-slate-600' : style ? style.text : 'text-blue-700',
            )}
            data-testid={`strategy-link-${s.id}`}
          >
            {it.entry && <BiasIcon bias={it.entry.bias} label={text.bias(it.entry.bias)} />}
            <Ltr className="break-words">{s.name}</Ltr>
          </Link>
          {s.notes && (
            <span className="inline-flex text-amber-600" title={t('strategies.list.hasNotes')}>
              <StickyNote className="size-4" aria-hidden="true" />
              <span className="sr-only">{t('strategies.list.hasNotes')}</span>
            </span>
          )}
          {!s.visible && (
            <span className="rounded border border-slate-300 bg-slate-100 px-1.5 text-xs font-medium text-slate-800" data-testid={`strategy-hidden-${s.id}`}>
              {t('strategies.list.hidden')}
            </span>
          )}
          {it.row.optionCount > 0 && (
            <span className="ms-auto inline-flex items-center gap-2 text-xs text-slate-600" data-testid={`strategy-figures-${s.id}`}>
              <span>{t('strategies.list.optionCount', { count: it.row.optionCount })}</span>
              {it.row.totals.closedCount > 0 && <PlMoney value={it.row.totals.realisedPl} />}
            </span>
          )}
        </div>
        {!it.entry && (
          <span className="inline-flex shrink-0">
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
              <Trash2 className="size-4 text-red-600" />
            </IconButton>
          </span>
        )}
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
      <p className="text-xs text-slate-500">{t('strategies.allAccounts')}</p>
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

      {model.levels.length > 0 && (
        <div className="grid min-w-0 grid-cols-1 items-start gap-3 md:grid-cols-2 2xl:grid-cols-4" data-testid="strategies-levels">
          {model.levels.map((lv) => (
            <Card key={lv.level} className="min-w-0 p-3">
              <section aria-labelledby={`level-${lv.level}`} data-testid={`strategies-level-${lv.level}`}>
                <h2 id={`level-${lv.level}`} className="mb-2 text-base font-semibold text-slate-900">
                  {text.level(lv.level)}
                </h2>
                {lv.groups.map((g) => {
                  const groupName = text.group(g.group);
                  const toShow = groupToggleIds(g.items, true);
                  const toHide = groupToggleIds(g.items, false);
                  return (
                    <div key={g.group} className="mb-3 last:mb-0">
                      <div className="flex flex-wrap items-center justify-between gap-x-2 border-b border-slate-200">
                        <h3 className="text-sm font-semibold text-slate-600">{groupName}</h3>
                        {/* Both buttons stay rendered (and enabled) so keyboard focus is not lost after a click. */}
                        <span className="inline-flex">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-xs"
                            aria-label={t('strategies.list.groupShowAllAria', { group: groupName })}
                            onClick={() => setVisible(toShow, true, t('strategies.list.announceGroupShown', { count: toShow.length, group: groupName }))}
                          >
                            {t('strategies.list.groupShowAll')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-xs"
                            aria-label={t('strategies.list.groupHideAllAria', { group: groupName })}
                            onClick={() => setVisible(toHide, false, t('strategies.list.announceGroupHidden', { count: toHide.length, group: groupName }))}
                          >
                            {t('strategies.list.groupHideAll')}
                          </Button>
                        </span>
                      </div>
                      <ul className="flex flex-col">{g.items.map(item)}</ul>
                    </div>
                  );
                })}
              </section>
            </Card>
          ))}
        </div>
      )}

      {(filters.level === 'ALL' || filters.level === 'CUSTOM') && filters.bias === 'ALL' && (model.custom.length > 0 || !hasCustom) && (
        <Card className="min-w-0 p-3">
          <section aria-labelledby="strategies-custom" data-testid="strategies-custom">
            <h2 id="strategies-custom" className="mb-2 text-base font-semibold text-slate-900">
              {t('strategies.list.custom')}
            </h2>
            {model.custom.length > 0 ? (
              <ul className="flex flex-col">{model.custom.map(item)}</ul>
            ) : (
              <p className="text-sm text-slate-600">{t('strategies.list.customEmpty')}</p>
            )}
          </section>
        </Card>
      )}

      {editing !== null && (
        <StrategyDialog strategy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => setEditing(null)} />
      )}
    </div>
  );
}
