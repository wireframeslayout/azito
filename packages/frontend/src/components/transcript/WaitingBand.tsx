import { Button } from '../ui';

interface WaitingBandProps {
  /** Whether a conversation other than the one shown has asked something and waits. */
  waiting: boolean;
  label: string;
  /** Names the button that goes there; absent, the band is that button. */
  action?: string;
  onGo: () => void;
}

/** Over a conversation that is read: another one waits for the person, and the way to it. */
export default function WaitingBand({ waiting, label, action, onGo }: WaitingBandProps) {
  return (
    <div role="status">
      {waiting && (action === undefined
        ? <Button size="sm" variant="primary" className="waiting-band-button" onClick={onGo}>{label}</Button>
        : (
          <div className="waiting-band">
            <span>{label}</span>
            <Button size="sm" variant="primary" onClick={onGo}>{action}</Button>
          </div>
        ))}
    </div>
  );
}
