import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { absenceOf, MediaScopeContext, useMedia } from './mediaScope';
import { useMediaLightbox } from './mediaLightbox';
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

/**
 * One thumbnail in a box of a fixed shape, so that nothing moves when its picture arrives. `more` pictures are not shown
 * as tiles: this one leads to them, also when its own picture cannot be shown.
 */
function Tile({ image, imageKey, more, onOpen, onOpenRest }: { image: MediaBlock; imageKey: string; more: number; onOpen: () => void; onOpenRest: () => void }) {
  const { t } = useTranslation('transcript');
  const { ref, seen } = useSeen<HTMLDivElement>();
  const absence = absenceOf(image);
  const { load, retry, fail } = useMedia(image.mediaId, image.mediaType, seen && !absence);
  const reason = absence ?? (load.status === 'error' ? load.reason : null);

  return (
    <div ref={ref} className="media-tile">
      {reason ? (
        <div className="media-tile-state">
          <Icon name="image" size={20} />
          <span className="media-tile-name">{image.name}</span>
          <span role="status">{t(`media.failure.${reason}`)}</span>
          {!absence && <button type="button" className="btn media-retry" onClick={retry}>{t('media.retry')}</button>}
          {more > 0 && (
            <button type="button" className="btn media-retry" data-media-image-key={imageKey} onClick={onOpenRest} aria-label={t('media.openRest', { count: more })}>+{more}</button>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="media-tile-open"
          data-media-image-key={imageKey}
          onClick={onOpen}
          aria-label={more > 0 ? t('media.openMore', { name: image.name, count: more }) : t('media.open', { name: image.name })}
        >
          {load.status === 'ready'
            ? <img src={load.url} alt={image.name} onError={fail} style={{ pointerEvents: 'none' }} />
            : <span className="media-tile-state" style={{ pointerEvents: 'none' }}>{t('media.loading')}</span>}
          {more > 0 && <span className="media-tile-more" aria-hidden="true" style={{ pointerEvents: 'none' }}>+{more}</span>}
        </button>
      )}
    </div>
  );
}

/** The pictures of one place in a conversation: one large, two side by side, or two and how many more there are. */
export default function ImageTiles({ images, imageKeys, imageAliases = [], role }: { images: MediaBlock[]; imageKeys: readonly string[]; imageAliases?: readonly (string | undefined)[]; role: 'pending' | 'recorded' | 'other' }) {
  const lightbox = useMediaLightbox();
  const scope = useContext(MediaScopeContext);
  const shown = images.slice(0, 2);
  const rest = images.length - shown.length;
  const registrationKey = JSON.stringify(images.map((image, i) => [imageKeys[i], imageAliases[i], image.mediaId, image.name, image.mediaType, image.state, image.size]));
  const registration = useRef({ imageKeys, images, imageAliases });
  registration.current = { imageKeys, images, imageAliases };
  useLayoutEffect(() => lightbox.register(registration.current.imageKeys, registration.current.images, registration.current.imageAliases, role), [lightbox.register, registrationKey, role]);
  // The first of those without a tile that the record has bytes for; the first of them when it has none.
  const openRest = () => lightbox.open(
    imageKeys,
    images,
    Math.max(shown.length, images.findIndex((image, i) => i >= shown.length && !absenceOf(image))),
    scope,
    role,
    imageKeys[shown.length - 1],
  );
  return (
    <>
      <div className={images.length === 1 ? 'media-tiles is-single' : 'media-tiles'}>
        {shown.map((image, i) => (
          <Tile key={`${image.mediaId}-${i}`} image={image} imageKey={imageKeys[i]} more={i === shown.length - 1 ? rest : 0} onOpen={() => lightbox.open(imageKeys, images, i, scope, role)} onOpenRest={openRest} />
        ))}
      </div>
    </>
  );
}
