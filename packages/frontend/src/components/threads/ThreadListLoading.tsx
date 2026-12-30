import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** A read shorter than this shows nothing at all. */
const SKELETON_AFTER_MS = 300;

/** The shape of rows, while the list is read for the first time. */
export default function ThreadListLoading() {
  const { t } = useTranslation('common');
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className="thread-skeleton" role="status">
      <span className="sr-only">{t('states.loading')}</span>
      {[0, 1, 2].map((row) => <div key={row} aria-hidden="true"><span /><span /></div>)}
    </div>
  );
}
