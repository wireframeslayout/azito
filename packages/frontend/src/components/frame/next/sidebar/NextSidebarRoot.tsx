import { useRef, useState } from 'react';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import AddServerDialog from './AddServerDialog';
import SidebarColumn from './SidebarColumn';
import SidebarSheet from './SidebarSheet';
import { useSidebarLayout } from './useSidebarLayout';
import './nextSidebar.css';

/** The new screen's sidebar: a column, or a sheet on a narrow screen. What outlives both is held here. */
export default function NextSidebarRoot() {
  const layout = useSidebarLayout();
  const isMobile = useIsMobile();
  const [addRequest, setAddRequest] = useState(0);
  const addEnvironment = () => setAddRequest((count) => count + 1);
  const sheetOpen = useRef(false);

  return (
    <>
      {isMobile
        ? <SidebarSheet onAddEnvironment={addEnvironment} openRef={sheetOpen} />
        : <SidebarColumn layout={layout} onAddEnvironment={addEnvironment} replacedSheet={sheetOpen} />}
      {addRequest > 0 && <AddServerDialog openRequest={addRequest} />}
    </>
  );
}
