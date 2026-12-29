import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LoadingState } from '../ui';
import type { FrameDestination } from './FrameProvider';

/**
 * Holds the current screen back until the location is the one it is to open with. The router applies a navigation after
 * the frame has already changed, and the screen would take the project of the old URL for the one the person chose.
 */
export default function FrameArrival({ destination, onArrive }: { destination: FrameDestination; onArrive: () => void }) {
  const navigate = useNavigate();
  const { key } = useLocation();
  const from = useRef(key);
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    navigate(destination.to, { replace: true, state: destination.state });
  }, [destination, navigate]);

  useEffect(() => {
    if (key !== from.current) onArrive();
  }, [key, onArrive]);

  return <LoadingState />;
}
