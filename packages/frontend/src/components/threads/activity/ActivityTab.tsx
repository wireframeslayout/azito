import { useContext } from 'react';
import ActivityPanel from './ActivityPanel';
import { ThreadActivityContext } from './threadActivityContext';

/** The activity pinned into the thread's tabs. */
export default function ActivityTab({ isVisible }: { isVisible: boolean }) {
  const host = useContext(ThreadActivityContext);
  if (!host) throw new Error('An activity tab outside a thread');
  return (
    <div className="activity-tab">
      <ActivityPanel host={host} isVisible={isVisible} variant="tab" onOpened={() => {}} />
    </div>
  );
}
