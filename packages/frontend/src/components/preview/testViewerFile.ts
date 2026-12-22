import { vi } from 'vitest';
import type { ViewerFile } from './viewerTypes';

export function testViewerFile(name: string): ViewerFile {
  return { name, tooltip: `/work/${name}`, location: '/work', download: vi.fn(), menuItems: [], stat: vi.fn(async () => ({ size: 3 })) };
}
