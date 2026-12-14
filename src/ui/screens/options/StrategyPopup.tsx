// The description of one strategy in a popup over the strategies list (owner request, 2026-12-14).
// Its options and the notes editor stay on the strategy's page, one click away.
import { ListTree, Pencil, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { OptionStrategy } from '../../../domain/types';
import { Modal } from '../../components/Dialog';
import { Button, Ltr, cx } from '../../components/ui';
import { BIAS_STYLE, BiasIcon, useCatalogText } from './catalogText';
import { CatalogAbout, OwnStrategyAbout } from './StrategyAbout';
import { catalogEntryOf, strategyBias } from './strategyList';

export function StrategyPopup({ strategy, onClose, onEdit }: { strategy: OptionStrategy; onClose: () => void; onEdit: () => void }) {
  const { t } = useTranslation('options');
  const text = useCatalogText();
  const navigate = useNavigate();
  const entry = catalogEntryOf(strategy);
  const bias = strategyBias(strategy);
  return (
    <Modal
      open
      wide={entry ? true : 'medium'}
      onOpenChange={(open) => !open && onClose()}
      title={
        <span className={cx('inline-flex items-center gap-2', bias && BIAS_STYLE[bias].text)} data-testid="strategy-popup-title">
          {bias && <BiasIcon bias={bias} label={text.bias(bias)} />}
          <Ltr className="break-words">{strategy.name}</Ltr>
        </span>
      }
      footer={
        <>
          <Button onClick={() => navigate(`/options/strategies/${strategy.id}`)} data-testid="strategy-popup-page">
            <ListTree className="size-4" />
            {t('strategies.detail.openPage')}
          </Button>
          {!entry && (
            <Button onClick={onEdit} data-testid="strategy-popup-edit">
              <Pencil className="size-4" />
              {t('strategies.detail.edit')}
            </Button>
          )}
          <Button variant="primary" onClick={() => navigate(`/options/new?strategy=${strategy.id}`)} data-testid="strategy-popup-add-option">
            <Plus className="size-4" />
            {t('strategies.detail.addOption')}
          </Button>
        </>
      }
    >
      <div data-testid="strategy-popup">
        {entry ? <CatalogAbout entry={entry} name={strategy.name} /> : <OwnStrategyAbout strategy={strategy} showNotes />}
        {entry && strategy.notes && (
          <section className="mt-3 border-t border-line pt-3">
            <h3 className="mb-1 text-sm font-semibold text-slate-800">{t('strategies.detail.notes')}</h3>
            <p className="text-sm break-words whitespace-pre-line text-slate-800">{strategy.notes}</p>
          </section>
        )}
      </div>
    </Modal>
  );
}
