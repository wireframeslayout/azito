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

interface PendingTileFocus {
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface RegisteredImage {
  token: symbol;
  alias?: string;
}

interface FocusTarget {
  key: string;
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
  const registeredImages = useRef(new Map<string, RegisteredImage>());
  const closeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pendingTileFocus = useRef(new Map<string, PendingTileFocus>());
  const lastConversation = useRef(conversationKey);
  const returnTarget = useRef<FocusTarget | null>(null);

  const focusFallback = useCallback((): HTMLElement | null => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    return surface.querySelector<HTMLElement>('textarea:not(:disabled), input:not(:disabled):not([type="hidden"]):not([type="file"])')
      ?? surface.querySelector<HTMLElement>('[data-chat-focus-fallback]');
  }, [surfaceRef]);
  const rememberTileFocus = useCallback((key: string) => {
    const previous = pendingTileFocus.current.get(key);
    if (previous) clearTimeout(previous.timer);
    const expiresAt = Date.now() + 1000;
    const timer = setTimeout(() => pendingTileFocus.current.delete(key), 1000);
    pendingTileFocus.current.set(key, { expiresAt, timer });
  }, []);
  const register = useCallback((keys: readonly string[], images: MediaBlock[], imageAliases: readonly (string | undefined)[], role: 'pending' | 'recorded' | 'other') => {
    const token = Symbol('media-registration');
    for (const key of keys) {
      const timer = closeTimers.current.get(key);
      if (timer) clearTimeout(timer);
      closeTimers.current.delete(key);
      registrations.current.set(key, token);
    }
    for (let index = 0; index < images.length; index += 1) {
      const key = keys[index];
      if (!key) continue;
      registeredImages.current.set(key, { token, alias: imageAliases[index] });
      const pendingKey = imageAliases[index] && pendingTileFocus.current.has(imageAliases[index]!)
        ? imageAliases[index]!
        : key;
      const pending = pendingTileFocus.current.get(pendingKey);
      if (!pending || Date.now() >= pending.expiresAt) continue;
      const active = document.activeElement;
      if (!active || active === document.body) {
        const tile = [...(surfaceRef.current?.querySelectorAll<HTMLElement>('[data-media-image-key]') ?? [])]
          .find((element) => element.dataset.mediaImageKey === key);
        if (tile && !tile.closest('[inert]')) tile.focus({ preventScroll: true });
      }
      clearTimeout(pending.timer);
      pendingTileFocus.current.delete(pendingKey);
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
      // A recorded tile keeps its place. Any other one (a chat's message being sent or queued, a terminal's echo) is replaced.
      if (role !== 'recorded') {
        const active = document.activeElement;
        const focusedKey = active instanceof Element
          ? active.closest<HTMLElement>('[data-media-image-key]')?.dataset.mediaImageKey
          : undefined;
        const focusedIndex = focusedKey ? keys.indexOf(focusedKey) : -1;
        const focusedImage = focusedIndex >= 0 ? images[focusedIndex] : undefined;
        if (focusedKey && focusedImage && surfaceRef.current?.contains(active)) {
          rememberTileFocus(focusedKey);
        }
      }
      for (const key of keys) {
        if (registrations.current.get(key) !== token) continue;
        registrations.current.delete(key);
        if (registeredImages.current.get(key)?.token === token) registeredImages.current.delete(key);
        const timer = setTimeout(() => {
          closeTimers.current.delete(key);
          setCurrent((open) => {
            if (open?.key !== key) return open;
            return null;
          });
        }, 0);
        closeTimers.current.set(key, timer);
      }
    };
  }, [rememberTileFocus, surfaceRef]);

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
    returnTarget.current = { key: open.returnKey };
    rememberTileFocus(open.returnKey);
    setCurrent(null);
  }, [current, rememberTileFocus]);

  const forgetTileFocus = useCallback((key: string) => {
    const pending = pendingTileFocus.current.get(key);
    if (pending) clearTimeout(pending.timer);
    pendingTileFocus.current.delete(key);
  }, []);
  const getFocusReturnTarget = useCallback(() => {
    const target = returnTarget.current;
    const tiles = [...(surfaceRef.current?.querySelectorAll<HTMLElement>('[data-media-image-key]') ?? [])];
    if (target) {
      const exact = tiles.find((element) => element.dataset.mediaImageKey === target.key);
      // Focus is back on a tile: from here only that tile going away while focused may move it.
      if (exact) {
        forgetTileFocus(target.key);
        return exact;
      }
      const aliased = [...registeredImages.current].find(([, image]) => image.alias === target.key);
      const tile = aliased && tiles.find((element) => element.dataset.mediaImageKey === aliased[0]);
      if (tile) {
        forgetTileFocus(target.key);
        return tile;
      }
    }
    return focusFallback();
  }, [focusFallback, forgetTileFocus, surfaceRef]);
  const value = useMemo<LightboxController>(() => ({ open, register }), [open, register]);

  useEffect(() => {
    if (lastConversation.current !== conversationKey) {
      lastConversation.current = conversationKey;
      returnTarget.current = null;
      setCurrent(null);
    }
    if (!isVisible) setCurrent(null);
  }, [conversationKey, isVisible]);
  useEffect(() => () => {
    for (const timer of closeTimers.current.values()) clearTimeout(timer);
    for (const pending of pendingTileFocus.current.values()) clearTimeout(pending.timer);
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
