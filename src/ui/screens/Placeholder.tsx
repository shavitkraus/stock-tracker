import { Construction } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Card } from '../components/ui';

/** Stands in for a screen that a later milestone builds. */
export function Placeholder({ milestone }: { milestone: string }) {
  const { t } = useTranslation();
  return (
    <Card className="mx-auto mt-8 max-w-md text-center">
      <Construction className="mx-auto size-8 text-slate-400" />
      <p className="mt-3 font-medium">{t('placeholder.title', { milestone })}</p>
      <p className="mt-1 text-sm text-slate-500">{t('placeholder.body')}</p>
    </Card>
  );
}
