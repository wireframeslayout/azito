import i18n from './index';
import enNext from './locales/en/next.json';
import jaNext from './locales/ja/next.json';

type Words = { [key: string]: string | Words };

const OVERLAYS: Record<string, Record<string, Words>> = { en: enNext, ja: jaNext };

/** The bundles as the current screen has them. They are replaced in the store, never written into. */
const BASES = Object.fromEntries(Object.entries(OVERLAYS).map(([lng, overlay]) => [
  lng, Object.fromEntries(Object.keys(overlay).map((ns) => [ns, i18n.getResourceBundle(lng, ns) as Words])),
]));

let laid = false;

function layOver(base: Words, over: Words): Words {
  const merged: Words = { ...base };
  for (const [key, value] of Object.entries(over)) {
    merged[key] = typeof value === 'string' ? value : layOver(base[key] as Words, value);
  }
  return merged;
}

/** Lays the new screen's words over the shared ones, or takes them off. Screens that are open redraw. */
export function setNewScreenWording(on: boolean): void {
  if (on === laid) return;
  laid = on;
  for (const [lng, overlay] of Object.entries(OVERLAYS)) {
    for (const [ns, words] of Object.entries(overlay)) {
      const base = BASES[lng][ns];
      i18n.addResourceBundle(lng, ns, on ? layOver(base, words) : base, false, true);
    }
  }
}
