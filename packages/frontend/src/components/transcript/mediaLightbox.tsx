import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ImageLightbox from './ImageLightbox';
import type { MediaBlock } from './transcriptTypes';
import { MediaScopeContext, type MediaScope } from './mediaScope';

interface OpenLightbox {
  keys: readonly string[];
  images: MediaBlock[];
  key: string;
  returnKey: string;
  index: number;
  scope: MediaScope | null;
  returnIndex: number;
  role: 'pending' | 'recorded' | 'other';
}

interface LightboxController {
  open: (keys: readonly string[], images: MediaBlock[], index: number, scope: MediaScope | null, role: 'pending' | 'recorded' | 'other', returnKey?: string) => void;
  register: (keys: readonly string[], images: MediaBlock[], imageAliases: readonly (string | undefined)[], role: 'pending' | 'recorded' | 'other') => () => void;
}

const LightboxContext = createContext<LightboxController | null>(null);

export function useMediaLightbox(): LightboxController {
  const value = useContext(LightboxContext);
  if (!value) throw new Error('MediaLightboxProvider is required');
  return value;
}

/** Keeps an image viewer alive while its message moves between transcript renderers. */
export function MediaLightboxProvider({ children, conversationKey = 'default', isVisible = true, surfaceRef }: {
  children: ReactNode;
  conversationKey?: string;
  isVisible?: boolean;
  surfaceRef: { current: HTMLDivElement | null };
}) {
  const [current, setCurrent] = useState<OpenLightbox | null>(null);
  const registrations = useRef(new Map<string, symbol>());
  const closeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const lastConversation = useRef(conversationKey);
  const returnTarget = useRef<HTMLElement | null>(null);

  const focusFallback = useCallback((): HTMLElement | null => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    return surface.querySelector<HTMLElement>('textarea:not(:disabled), input:not(:disabled):not([type="hidden"]):not([type="file"])')
      ?? surface.querySelector<HTMLElement>('[data-chat-focus-fallback]');
  }, [surfaceRef]);
  const register = useCallback((keys: readonly string[], images: MediaBlock[], imageAliases: readonly (string | undefined)[], role: 'pending' | 'recorded' | 'other') => {
    const token = Symbol('media-registration');
    for (const key of keys) {
      const timer = closeTimers.current.get(key);
      if (timer) clearTimeout(timer);
      closeTimers.current.delete(key);
      registrations.current.set(key, token);
    }
    setCurrent((open) => {
      if (!open) return open;
      let index = keys.indexOf(open.key);
      let nextKey = open.key;
      if (index < 0) {
        const leaving = closeTimers.current.get(open.key);
        if (!leaving || open.role !== 'pending' || role !== 'recorded') return open;
        const candidate = images.findIndex((image, i) => imageAliases[i] === open.key && image.mediaId === open.images[open.index].mediaId);
        if (candidate < 0) return open;
        clearTimeout(leaving);
        closeTimers.current.delete(open.key);
        index = candidate;
        nextKey = keys[index];
      }
      const returnIndex = keys.indexOf(open.returnKey) >= 0 ? keys.indexOf(open.returnKey)
        : images.findIndex((image, i) => imageAliases[i] === open.returnKey && image.mediaId === open.images[open.returnIndex].mediaId);
      const nextReturnKey = returnIndex >= 0 ? keys[returnIndex] : open.returnKey;
      if (keys.length === open.keys.length && keys.every((key, i) => key === open.keys[i])
        && images.length === open.images.length
        && images.every((image, i) => image.mediaId === open.images[i].mediaId && image.name === open.images[i].name
          && image.mediaType === open.images[i].mediaType && image.state === open.images[i].state && image.size === open.images[i].size)) return open;
      const nextImages = [...images];
      // The provisional and recorded IDs may differ. Keep the bytes already on screen for this same message position.
      if (nextImages[index].mediaId !== open.images[open.index].mediaId) nextImages[index] = open.images[open.index];
      return { ...open, images: nextImages, keys, key: nextKey, returnKey: nextReturnKey, returnIndex: returnIndex >= 0 ? returnIndex : open.returnIndex, index, scope: open.scope, role };
    });
    return () => {
      for (const key of keys) {
        if (registrations.current.get(key) !== token) continue;
        registrations.current.delete(key);
        const timer = setTimeout(() => {
          closeTimers.current.delete(key);
          setCurrent((open) => {
            if (open?.key !== key) return open;
            returnTarget.current = returnTarget.current ?? focusFallback();
            return null;
          });
        }, 0);
        closeTimers.current.set(key, timer);
      }
    };
  }, [focusFallback]);

  const open = useCallback((keys: readonly string[], images: MediaBlock[], index: number, scope: MediaScope | null, role: 'pending' | 'recorded' | 'other', returnKey = keys[index]) => {
    returnTarget.current = null;
    setCurrent({ keys, images, key: keys[index], returnKey, returnIndex: Math.max(0, keys.indexOf(returnKey)), index, scope, role });
  }, []);
  const step = useCallback((index: number) => {
    setCurrent((previous) => previous && index >= 0 && index < previous.images.length
      ? { ...previous, key: previous.keys[index], index }
      : previous);
  }, []);


  const close = useCallback(() => {
    const open = current;
    if (!open) return;
    const opener = [...(surfaceRef.current?.querySelectorAll<HTMLElement>('[data-media-image-key]') ?? [])]
      .find((element) => element.dataset.mediaImageKey === open.returnKey);
    returnTarget.current = returnTarget.current ?? opener ?? focusFallback();
    setCurrent(null);
  }, [current, focusFallback, surfaceRef]);

  const getFocusReturnTarget = useCallback(() => returnTarget.current, []);
  const value = useMemo<LightboxController>(() => ({ open, register }), [open, register]);

  useEffect(() => {
    if (lastConversation.current !== conversationKey) {
      lastConversation.current = conversationKey;
      setCurrent((open) => {
        if (open) returnTarget.current = returnTarget.current ?? focusFallback();
        return null;
      });
    }
    if (!isVisible) setCurrent(null);
  }, [conversationKey, isVisible, focusFallback]);
  useEffect(() => () => {
    for (const timer of closeTimers.current.values()) clearTimeout(timer);
  }, []);

  const visible = isVisible && current !== null;
  return (
    <LightboxContext.Provider value={value}>
      {children}
      {visible && current && (
        <MediaScopeContext value={current.scope}>
        <ImageLightbox
          images={current.images}
          index={current.index}
          onIndexChange={step}
          onClose={close}
          fallbackFocusTo={getFocusReturnTarget}
        />
        </MediaScopeContext>
      )}
    </LightboxContext.Provider>
  );
}
