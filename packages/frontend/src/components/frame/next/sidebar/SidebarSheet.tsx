import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { useMobileShellPortalNode } from '../../../../hooks/useMobileShellPortalNode';
import { useOpenGlobalSearch } from '../../../search/GlobalSearch';
import { BottomSheet } from '../../../ui/BottomSheet';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import NextSidebar from './NextSidebar';

/** The sidebar of a narrow screen: a thin row at the top, whose "Menu" opens it in a sheet. */
export default function SidebarSheet({ onAddEnvironment }: { onAddEnvironment: () => void }) {
  const { t } = useTranslation('workspace');
  const openSearch = useOpenGlobalSearch();
  const slot = useMobileShellPortalNode();
  const { key } = useLocation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);

  // A destination was chosen.
  useEffect(() => { setOpen(false); }, [key]);

  return (
    <>
      {slot && createPortal(
        <div className="next-sidebar-bar">
          <Button ref={trigger} size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
            <Icon name="menu" size={16} />
            {t('frame.next.menu')}
          </Button>
          <span>{t('frame.next.title')}</span>
        </div>,
        slot,
      )}
      <BottomSheet open={open} onClose={close} label={t('frame.next.menu')}>
        <NextSidebar onSearch={() => { close(); openSearch(trigger.current); }} onAddEnvironment={onAddEnvironment} onOpen={close} />
      </BottomSheet>
    </>
  );
}
