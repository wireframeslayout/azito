import { useCallback, useRef } from 'react';
import { browserTabKey } from '../../../../lib/browserGroup';
import BrowserView from '../../../BrowserView';
import ReadScopeGate from '../../../ReadScopeGate';
import ExclusiveView from '../tabs/exclusiveView';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';

function Browser({ data, isVisible, setData, setTitle }: TabBodyProps<TabData['browser']>) {
  const latest = useRef({ data, setData });
  latest.current = { data, setData };
  // `BrowserView` tells the page again whenever this callback is another one.
  const keepPage = useCallback((pageId: string) => latest.current.setData({ ...latest.current.data, pageId }), []);

  return (
    <ExclusiveView viewKey={browserTabKey(data.serverName, data.groupId)} isVisible={isVisible}>
      {() => (
        <BrowserView
          serverName={data.serverName}
          groupId={data.groupId}
          initialTabId={data.pageId}
          onActiveTabChange={keepPage}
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
