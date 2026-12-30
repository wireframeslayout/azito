import { useRef, useState } from 'react';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import MobileFrame from '../mobile/MobileFrame';
import AddServerDialog from './AddServerDialog';
import SidebarColumn from './SidebarColumn';
import { useSidebarLayout } from './useSidebarLayout';
import './nextSidebar.css';

/** The new screen's sidebar: a column, or on a narrow screen a menu at the bottom. What outlives both is held here. */
export default function NextSidebarRoot() {
  const layout = useSidebarLayout();
  const isMobile = useIsMobile();
  const [addRequest, setAddRequest] = useState(0);
  const addEnvironment = () => setAddRequest((count) => count + 1);
  const menuOpenOnMobile = useRef(false);
  const columnScrollTop = useRef(0);
  const listScrollTop = useRef(0);

  return (
    <>
      {isMobile
        ? <MobileFrame onAddEnvironment={addEnvironment} menuOpenRef={menuOpenOnMobile} listScrollTop={listScrollTop} />
        : <SidebarColumn layout={layout} onAddEnvironment={addEnvironment} replacedSheet={menuOpenOnMobile} scrollTop={columnScrollTop} />}
      {addRequest > 0 && <AddServerDialog openRequest={addRequest} />}
    </>
  );
}
