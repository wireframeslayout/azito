import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import ImageLightbox from './ImageLightbox';
import { useMedia } from './mediaScope';
import type { MediaBlock } from './transcriptTypes';

/** How far outside the view a picture begins to be read. */
const AHEAD = '200px';

/** True from the first time the element is in (or near) the view. */
function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: AHEAD });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  return { ref, seen };
}

/** One thumbnail in a box of a fixed shape, so that nothing moves when its picture arrives. */
function Tile({ image, more, onOpen }: { image: MediaBlock; more: number; onOpen: () => void }) {
  const { t } = useTranslation('transcript');
  const { ref, seen } = useSeen<HTMLDivElement>();
  const expired = image.state === 'expired';
  const { load, retry } = useMedia(image.mediaId, image.mediaType, seen && !expired);
  const reason = expired ? 'media_gone' : load.status === 'error' ? load.reason : null;

  return (
    <div ref={ref} className="media-tile">
      {reason ? (
        <div className="media-tile-state" role="status">
          <Icon name="image" size={20} />
          <span className="media-tile-name">{image.name}</span>
          <span>{t(`media.failure.${reason}`)}</span>
          {!expired && <button type="button" className="btn media-retry" onClick={retry}>{t('media.retry')}</button>}
        </div>
      ) : (
        <button
          type="button"
          className="media-tile-open"
          onClick={onOpen}
          aria-label={more > 0 ? t('media.openMore', { name: image.name, count: more }) : t('media.open', { name: image.name })}
        >
          {load.status === 'ready'
            ? <img src={load.url} alt={image.name} />
            : <span className="media-tile-state">{t('media.loading')}</span>}
          {more > 0 && <span className="media-tile-more" aria-hidden="true">+{more}</span>}
        </button>
      )}
    </div>
  );
}

/** The pictures of one place in a conversation: one large, two side by side, or two and how many more there are. */
export default function ImageTiles({ images }: { images: MediaBlock[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const shown = images.slice(0, 2);
  const rest = images.length - shown.length;
  return (
    <>
      <div className={images.length === 1 ? 'media-tiles is-single' : 'media-tiles'}>
        {shown.map((image, i) => (
          <Tile key={`${image.mediaId}-${i}`} image={image} more={i === shown.length - 1 ? rest : 0} onOpen={() => setOpen(i)} />
        ))}
      </div>
      {open !== null && <ImageLightbox images={images} index={open} onIndexChange={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}
