import { useSyncExternalStore } from 'react';

export const COLLAPSED_KEY = 'azito.frame.next.activityCollapsed';

export type SectionName = 'artifacts' | 'references' | 'changes' | 'running' | 'workflow' | 'history';

const listeners = new Set<() => void>();

/** The folded sections; all are open where nothing readable is saved. */
function read(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether a section is folded on this device, and the switch. */
export function useCollapsed(name: SectionName): [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, () => read().includes(name));
  const toggle = () => {
    const names = read();
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed ? names.filter((other) => other !== name) : [...names, name]));
    } catch (error) {
      console.error('The folded sections could not be saved', error);
    }
    listeners.forEach((listener) => listener());
  };
  return [collapsed, toggle];
}
