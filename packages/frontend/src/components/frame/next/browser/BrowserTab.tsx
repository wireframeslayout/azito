import { useCallback, useRef } from 'react';
import { browserTabKey } from '../../../../lib/browserGroup';
import BrowserView from '../../../BrowserView';
import ReadScopeGate from '../../../ReadScopeGate';
import ExclusiveView from '../tabs/exclusiveView';
import { setViewLive } from './liveViews';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';

function Browser({ data, isVisible, setData, setTitle }: TabBodyProps<TabData['browser']>) {
  const latest = useRef({ data, setData });
  latest.current = { data, setData };
  // Held here, which stays while the view is taken down.
  const urlDraft = useRef<string | undefined>(undefined);
  const viewKey = browserTabKey(data.serverName, data.groupId);
  // `BrowserView` tells the page again whenever this callback is another one.
  const keepPage = useCallback((pageId: string) => latest.current.setData({ ...latest.current.data, pageId }), []);

  return (
    <ExclusiveView viewKey={viewKey} isVisible={isVisible}>
      {() => (
        <BrowserView
          serverName={data.serverName}
          groupId={data.groupId}
          initialTabId={data.pageId}
          onActiveTabChange={keepPage}
          urlDraft={urlDraft.current}
          onUrlDraftChange={(draft) => { urlDraft.current = draft; }}
          onLiveChange={(isLive) => setViewLive(viewKey, isLive)}
          onActiveTabMeta={({ url, title }) => {
            // Nothing is known of the page before the hub has listed it: the saved name stays until then.
            if (url !== null || title !== null) setTitle(title ?? '');
          }}
        />
      )}
    </ExclusiveView>
  );
}

export default function BrowserTab(props: TabBodyProps<TabData['browser']>) {
  return (
    <ReadScopeGate>
      <Browser {...props} />
    </ReadScopeGate>
  );
}
