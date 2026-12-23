/** Storage entries being dragged inside the storage list, to be moved. */
export const STORAGE_DRAG_TYPE = 'application/x-azito-storage';

const INTERNAL_DRAG_TYPES = ['application/x-azito-tab', STORAGE_DRAG_TYPE];

/** A drag that carries files from outside the page. A tab or storage entries being dragged are not. */
export function isFileDrag(dataTransfer: Pick<DataTransfer, 'types'>): boolean {
  const types = Array.from(dataTransfer.types);
  return types.includes('Files') && !INTERNAL_DRAG_TYPES.some((type) => types.includes(type));
}

export function isStorageDrag(dataTransfer: Pick<DataTransfer, 'types'>): boolean {
  return Array.from(dataTransfer.types).includes(STORAGE_DRAG_TYPE);
}
