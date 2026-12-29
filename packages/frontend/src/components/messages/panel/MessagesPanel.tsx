import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAgentDefinitions } from '../../../hooks/useAgentDefinitions';
import { Button } from '../../ui/Button';
import { CompactState } from '../../ui/EmptyState';
import { ToggleField } from '../../ui/ToggleField';
import { MessageState } from '../MessageState';
import MessageThread from './MessageThread';
import type { MessagePeerSummary, MessagesOverview } from './types';

export interface MessagesPanelProps {
  overview: MessagesOverview;
  /** The last read failed; what is shown was read before. */
  stale: boolean;
  onRetry: () => void;
  onClose: () => void;
  toggle: { checked: boolean; busy: boolean; error?: string; onChange: (checked: boolean) => void };
}

/** The other conversations of one conversation's messages, newest first; choosing one shows what was said. */
export default function MessagesPanel({ overview, stale, onRetry, onClose, toggle }: MessagesPanelProps) {
  const { t } = useTranslation('chat');
  const { agents } = useAgentDefinitions('worker');
  const [selected, setSelected] = useState<string | null>(null);
  const cameFrom = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const peer = overview.peers.find((one) => one.number === selected);

  useEffect(() => {
    if (selected !== null || cameFrom.current === null) return;
    list.current?.querySelector<HTMLElement>(`[data-peer="${cameFrom.current}"]`)?.focus();
  }, [selected]);

  const harnessName = (one: MessagePeerSummary) => agents.find((agent) => agent.type === one.harness)?.label;
  const about = (one: MessagePeerSummary) => [one.name === one.number ? null : one.number, harnessName(one)].filter(Boolean).join(' ・ ');

  if (peer) {
    return (
      <MessageThread
        key={peer.number}
        number={overview.number}
        peer={peer}
        about={about(peer)}
        onBack={() => setSelected(null)}
        onClose={onClose}
      />
    );
  }
  return (
    <div ref={list} className="messages-view">
      <div className="messages-head">
        <h3 className="messages-title">{t('messaging.title')}</h3>
        <span className="messages-today">{t('messaging.today', { count: overview.countSince })}</span>
      </div>
      {stale && (
        <p className="messages-stale" role="status">
          {t('messaging.stale')} <Button size="sm" variant="ghost" onClick={onRetry}>{t('retry')}</Button>
        </p>
      )}
      <div className="messages-scroll">
        {overview.peers.length === 0 ? (
          <CompactState icon="link" title={t('messaging.empty')} description={t('messaging.emptyHint')} />
        ) : (
          <ul className="messages-peers">
            {overview.peers.map((one) => (
              <li key={one.number}>
                <button
                  type="button"
                  className="messages-peer row-hover"
                  data-peer={one.number}
                  onClick={() => { cameFrom.current = one.number; setSelected(one.number); }}
                >
                  <span className="messages-peer-head">
                    <span className="messages-peer-name">{one.name}</span>
                    <span className="messages-peer-about">{about(one)}</span>
                    <span className="messages-peer-count">{t('messaging.count', { count: one.count })}</span>
                  </span>
                  <span className="messages-peer-excerpt">
                    {one.last.direction === 'out' ? t('messaging.you', { text: one.last.excerpt }) : one.last.excerpt}
                  </span>
                  <span className="messages-state">
                    <MessageState state={one.last.state} reason={one.last.reason} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {overview.available && (
        <div className="messages-foot">
          <ToggleField
            label={t('messaging.toggle')}
            checked={toggle.checked}
            disabled={toggle.busy}
            error={toggle.error}
            onChange={toggle.onChange}
          />
        </div>
      )}
    </div>
  );
}
