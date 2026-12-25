// Characters a person cannot see in a difference but a model can read: zero width, direction overrides, tag characters,
// fillers, control characters. They are refused. The few that ordinary text needs are allowed only where it needs them:
// a joiner between emoji, the emoji / keycap variation selectors, and one ideographic variation selector after a kanji.
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\u2800]/u;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
/** What may stand before a joiner inside an emoji: a pictograph, its variation selector or a skin tone. */
const EMOJI_PART = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f]/u;
const HAN = /\p{Script=Han}/u;

function isNeeded(chars: string[], i: number): boolean {
  const code = chars[i].codePointAt(0)!;
  const before = chars[i - 1] ?? '';
  if (code === 0x0a || code === 0x09) return true;
  if (code === 0x200d) return EMOJI_PART.test(before) && PICTOGRAPH.test(chars[i + 1] ?? '');
  if (code === 0xfe0f || code === 0xfe0e) return PICTOGRAPH.test(before) || /[0-9#*]/.test(before);
  if (code >= 0xe0100 && code <= 0xe01ef) return HAN.test(before);
  return false;
}

export function codePointName(char: string): string {
  return `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** The hidden characters of the text that nothing explains, by 1-based line. */
export function hiddenCharacters(text: string): Array<{ line: number; code: string }> {
  const found: Array<{ line: number; code: string }> = [];
  text.split('\n').forEach((content, index) => {
    const chars = [...content];
    chars.forEach((char, i) => {
      if (HIDDEN.test(char) && !isNeeded(chars, i)) found.push({ line: index + 1, code: codePointName(char) });
    });
  });
  return found;
}
