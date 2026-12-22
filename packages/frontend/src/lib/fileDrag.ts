/** A drag that carries files from outside the page. A tab being dragged (`application/x-azito-tab`) is not one. */
export function isFileDrag(dataTransfer: Pick<DataTransfer, 'types'>): boolean {
  const types = Array.from(dataTransfer.types);
  return types.includes('Files') && !types.includes('application/x-azito-tab');
}
