import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '../../../ui';
import './nextTabs.css';

interface Slot {
  holder: string;
  /** The places that are seen, the one seen first first. */
  seen: string[];
}

const slots = new Map<string, Slot>();
const listeners = new Set<() => void>();

const changed = (): void => listeners.forEach((listener) => listener());

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function join(viewKey: string, place: string): void {
  const slot = slots.get(viewKey);
  slots.set(viewKey, slot ? { ...slot, seen: [...slot.seen, place] } : { holder: place, seen: [place] });
  changed();
}

function leave(viewKey: string, place: string): void {
  const slot = slots.get(viewKey)!;
  const seen = slot.seen.filter((other) => other !== place);
  if (seen.length === 0) slots.delete(viewKey);
  else slots.set(viewKey, { holder: slot.holder === place ? seen[0] : slot.holder, seen });
  changed();
}

function take(viewKey: string, place: string): void {
  slots.set(viewKey, { ...slots.get(viewKey)!, holder: place });
  changed();
}

interface ExclusiveViewProps {
  /** What is the same content has the same string. */
  viewKey: string;
  isVisible: boolean;
  children: () => ReactNode;
}

/**
 * Draws the content of one `viewKey` in only one place on the screen: the one seen first, until it is hidden or gone, or
 * another is asked to take it. The others draw nothing of it, and so open nothing.
 */
export default function ExclusiveView({ viewKey, isVisible, children }: ExclusiveViewProps) {
  const { t } = useTranslation('workspace');
  const place = useId();
  const ref = useRef<HTMLDivElement>(null);
  const holder = useSyncExternalStore(subscribe, () => slots.get(viewKey)?.holder ?? null);
  const holds = isVisible && holder === place;
  // Drawn a commit after it is held: whoever held it before has taken its content down by then.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!isVisible) return;
    join(viewKey, place);
    return () => leave(viewKey, place);
  }, [viewKey, place, isVisible]);
  useEffect(() => setReady(holds), [holds]);

  const elsewhere = isVisible && holder !== null && holder !== place;
  return (
    <div ref={ref} className="next-exclusive" tabIndex={-1}>
      {holds && ready && children()}
      <div role="status">
        {elsewhere && (
          <EmptyState
            title={t('frame.next.exclusive.elsewhere')}
            action={(
              <Button
                onClick={() => {
                  take(viewKey, place);
                  // The button goes with this state.
                  ref.current?.focus();
                }}
              >
                {t('frame.next.exclusive.showHere')}
              </Button>
            )}
          />
        )}
      </div>
    </div>
  );
}
