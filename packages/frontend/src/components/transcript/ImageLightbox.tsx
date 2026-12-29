import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';
import { Overlay } from '../ui/Overlay';
import { absenceOf, saveUrl, useMedia } from './mediaScope';
import type { MediaBlock } from './transcriptTypes';

interface Props {
  images: MediaBlock[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  fallbackFocusTo?: HTMLElement | null | (() => HTMLElement | null);
}

/** A picture at full size, with the others of its place in the conversation one step away. */
export default function ImageLightbox({ images, index, onIndexChange, onClose, fallbackFocusTo }: Props) {
  const { t } = useTranslation('transcript');
  const titleId = useId();
  const image = images[index];
  const absence = absenceOf(image);
  const { load, retry, fail } = useMedia(image.mediaId, image.mediaType, !absence);
  const reason = absence ?? (load.status === 'error' ? load.reason : null);
  const step = (by: number) => onIndexChange(Math.min(images.length - 1, Math.max(0, index + by)));

  // A button that becomes disabled (the last picture, one still loading) drops the focus, and the keys with it.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const focused = document.activeElement;
    if (!panel.current!.contains(focused) || (focused as HTMLButtonElement).disabled) panel.current!.focus();
  }, [index, load.status]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
  };

  return (
    <Overlay open onClose={onClose} labelledBy={titleId} maxWidth={960} fallbackFocusTo={fallbackFocusTo}>
      <div className="media-lightbox" ref={panel} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="media-lightbox-bar">
          <h2 id={titleId} className="media-lightbox-title">{image.name}</h2>
          {images.length > 1 && <span className="media-lightbox-count" aria-live="polite">{index + 1} / {images.length}</span>}
          <Button size="sm" disabled={load.status !== 'ready' || absence !== null} onClick={() => load.status === 'ready' && saveUrl(load.url, image.name)}>
            <Icon name="download" size={14} />
            {t('media.save')}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label={t('media.close')}><Icon name="close" size={14} /></Button>
        </div>
        <div className="media-lightbox-stage">
          {reason ? (
            <div className="media-tile-state" role="status">
              <span>{t(`media.failure.${reason}`)}</span>
              {!absence && <Button size="sm" onClick={retry}>{t('media.retry')}</Button>}
            </div>
          ) : load.status === 'ready'
            ? <img src={load.url} alt={image.name} onError={fail} />
            : <span className="media-tile-state" role="status">{t('media.loading')}</span>}
        </div>
        {images.length > 1 && (
          <div className="media-lightbox-nav">
            <Button size="sm" disabled={index === 0} onClick={() => step(-1)}>
              <Icon name="chevron-left" size={14} />{t('media.previous')}
            </Button>
            <Button size="sm" disabled={index === images.length - 1} onClick={() => step(1)}>
              {t('media.next')}<Icon name="chevron-right" size={14} />
            </Button>
          </div>
        )}
      </div>
    </Overlay>
  );
}
