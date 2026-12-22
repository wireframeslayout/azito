const UNITS = ['KB', 'MB', 'GB'] as const;

function scale(bytes: number): { value: number; unit: string } {
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < UNITS.length - 1) { value /= 1024; index++; }
  return { value, unit: UNITS[index] };
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const { value, unit } = scale(bytes);
  return `${value.toFixed(1)} ${unit}`;
}

/** For a narrow column: one decimal only below 10 (`2.1 MB`, `44 KB`). */
export function formatSizeCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const { value, unit } = scale(bytes);
  return `${value < 9.95 ? Number(value.toFixed(1)) : Math.round(value)} ${unit}`;
}
