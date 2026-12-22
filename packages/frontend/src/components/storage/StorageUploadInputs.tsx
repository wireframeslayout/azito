import { useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { itemsFromFolderInput, type StorageDropItem } from './storageDrop';

export interface UploadPickers {
  /** `accept` narrows the dialog (`image/*,video/*` offers a phone's photos). */
  pickFiles: (destination: string, accept?: string) => void;
  pickFolder: (destination: string) => void;
}

/** The two hidden file inputs behind "upload files" and "upload folder". Returns how to open them and the elements to render. */
export function useUploadPickers(onPick: (items: StorageDropItem[], destination: string) => void): UploadPickers & { inputs: ReactNode } {
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const destination = useRef('');

  function open(input: RefObject<HTMLInputElement | null>, into: string) {
    destination.current = into;
    input.current?.click();
  }
  function picked(input: HTMLInputElement, toItems: (files: File[]) => StorageDropItem[]) {
    const chosen = Array.from(input.files ?? []);
    input.value = '';
    if (chosen.length) onPick(toItems(chosen), destination.current);
  }

  return {
    pickFiles: (into, accept = '') => {
      if (files.current) files.current.accept = accept;
      open(files, into);
    },
    pickFolder: (into) => open(folder, into),
    inputs: <>
      <input ref={files} type="file" multiple hidden data-upload="files" onChange={(event) => picked(event.currentTarget, (list) => list.map((file) => ({ type: 'file', path: file.name, file })))} />
      <input ref={(element) => { folder.current = element; element?.setAttribute('webkitdirectory', ''); }} type="file" multiple hidden data-upload="folder" onChange={(event) => picked(event.currentTarget, itemsFromFolderInput)} />
    </>,
  };
}
