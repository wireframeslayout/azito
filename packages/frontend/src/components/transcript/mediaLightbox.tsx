import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import ImageLightbox from './ImageLightbox';
import type { MediaBlock } from './transcriptTypes';

interface OpenLightbox {
  keys: readonly string[];
  images: MediaBlock[];
  key: string;
  returnKey: string;
  index: number;
}

interface LightboxController {
  open: (keys: readonly string[], images: MediaBlock[], index: number, returnKey?: string) => void;
  register: (keys: readonly string[], images: MediaBlock[]) => () => void;
  step: (index: number) => void;
  close: () => void;
}

const LightboxContext = createContext<LightboxController | null>(null);

export function useMediaLightbox(): LightboxController {
  const value = useContext(LightboxContext);
  if (!value) throw new Error('MediaLightboxProvider is required');
  return value;
}

/** Keeps an image viewer alive while its message moves between transcript renderers. */
export function MediaLightboxProvider({ children, isVisible = true, surfaceRef }: {
  children: ReactNode;
  isVisible?: boolean;
  surfaceRef: { current: HTMLDivElement | null };
}) {
  const [current, setCurrent] = useState<OpenLightbox | null>(null);
  const registrations = useRef(new Map<string, symbol>());
  const closeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const register = useCallback((keys: readonly string[], images: MediaBlock[]) => {
    const token = Symbol('media-registration');
    for (const key of keys) {
      const timer = closeTimers.current.get(key);
      if (timer) clearTimeout(timer);
      closeTimers.current.delete(key);
      registrations.current.set(key, token);
    }
    setCurrent((open) => {
      if (!open) return open;
      const index = keys.indexOf(open.key);
      if (index < 0) return open;
      if (keys.length === open.keys.length && keys.every((key, i) => key === open.keys[i])
        && images.length === open.images.length
        && images.every((image, i) => image.mediaId === open.images[i].mediaId && image.name === open.images[i].name
          && image.mediaType === open.images[i].mediaType && image.state === open.images[i].state && image.size === open.images[i].size)) return open;
      const nextImages = [...images];
      // The provisional and recorded IDs may differ. Keep the bytes already on screen for this same message position.
      if (nextImages[index].mediaId !== open.images[open.index].mediaId) nextImages[index] = open.images[open.index];
      return { ...open, images: nextImages, keys, index };
    });
    return () => {
      for (const key of keys) {
        if (registrations.current.get(key) !== token) continue;
        registrations.current.delete(key);
        const timer = setTimeout(() => {
          closeTimers.current.delete(key);
          setCurrent((open) => open?.key === key ? null : open);
        }, 0);
        closeTimers.current.set(key, timer);
      }
    };
  }, []);

  const open = useCallback((keys: readonly string[], images: MediaBlock[], index: number, returnKey = keys[index]) => {
    setCurrent({ keys, images, key: keys[index], returnKey, index });
  }, []);
  const step = useCallback((index: number) => {
    setCurrent((previous) => previous && index >= 0 && index < previous.images.length
      ? { ...previous, key: previous.keys[index], index }
      : previous);
  }, []);

  const focusFallback = useCallback((): HTMLElement | null => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    const input = surface.querySelector<HTMLElement>('textarea:not(:disabled), input:not(:disabled):not([type="hidden"])');
    if (input) return input;
    return surface.querySelector<HTMLElement>('[data-chat-focus-fallback]');
  }, [surfaceRef]);
  const close = useCallback(() => {
    const key = current?.returnKey;
    setCurrent(null);
    requestAnimationFrame(() => {
      const target = key === undefined ? null : [...(surfaceRef.current?.querySelectorAll<HTMLElement>('[data-media-image-key]') ?? [])]
        .find((element) => element.dataset.mediaImageKey === key);
      (target ?? focusFallback())?.focus();
    });
  }, [current?.returnKey, focusFallback, surfaceRef]);

  useEffect(() => {
    if (!isVisible) setCurrent(null);
  }, [isVisible]);
  useEffect(() => () => {
    for (const timer of closeTimers.current.values()) clearTimeout(timer);
  }, []);

  const value: LightboxController = { open, register, step, close };
  const visible = isVisible && current !== null;
  return (
    <LightboxContext.Provider value={value}>
      {children}
      {visible && current && (
        <ImageLightbox
          images={current.images}
          index={current.index}
          onIndexChange={step}
          onClose={close}
          fallbackFocusTo={focusFallback()}
        />
      )}
    </LightboxContext.Provider>
  );
}
