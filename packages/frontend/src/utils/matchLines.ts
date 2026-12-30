/** The steps one matching may take; past them it gives up (under about a second and a half on 500 KiB). */
const MATCH_WORK_LIMIT = 20_000_000;

/**
 * For each line of `after`, the index of the line of `before` it is, unchanged, or -1: the longest common run of lines
 * (Myers, in linear space). `null` when the two differ too much to tell within the work limit.
 */
export function matchLines(before: readonly string[], after: readonly string[]): Int32Array | null {
  const ids = new Map<string, number>();
  const left = before.map((line) => {
    let id = ids.get(line);
    if (id === undefined) ids.set(line, id = ids.size);
    return id;
  });
  const right = after.map((line) => ids.get(line) ?? -1);
  const present = new Set(right);
  // A line only one side has can match nothing: left out, a rewrite costs next to nothing.
  const leftKept = [...left.keys()].filter((index) => present.has(left[index]));
  const rightKept = [...right.keys()].filter((index) => right[index] >= 0);
  const a = Int32Array.from(leftKept, (index) => left[index]);
  const b = Int32Array.from(rightKept, (index) => right[index]);
  const result = new Int32Array(after.length).fill(-1);
  const forward = new Int32Array(a.length + b.length + 4);
  const backward = new Int32Array(a.length + b.length + 4);
  let work = MATCH_WORK_LIMIT;

  /** A point of a shortest edit path between the two ranges, from both ends at once. */
  const middle = (al: number, ah: number, bl: number, bh: number): [number, number] | null => {
    const n = ah - al;
    const m = bh - bl;
    const delta = n - m;
    const odd = (delta & 1) !== 0;
    const max = Math.ceil((n + m) / 2);
    const offset = max + 1;
    forward[offset + 1] = 0;
    backward[offset + 1] = 0;
    for (let d = 0; d <= max; d++) {
      work -= 2 * (d + 1);
      if (work < 0) return null;
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && forward[offset + k - 1] < forward[offset + k + 1]) ? forward[offset + k + 1] : forward[offset + k - 1] + 1;
        let y = x - k;
        const from = x;
        while (x < n && y < m && a[al + x] === b[bl + y]) { x++; y++; }
        work -= x - from;
        forward[offset + k] = x;
        const other = delta - k;
        if (odd && other > -d && other < d && x <= n && y >= 0 && y <= m && x + backward[offset + other] >= n) return [al + x, bl + y];
      }
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && backward[offset + k - 1] < backward[offset + k + 1]) ? backward[offset + k + 1] : backward[offset + k - 1] + 1;
        let y = x - k;
        const from = x;
        while (x < n && y < m && a[ah - 1 - x] === b[bh - 1 - y]) { x++; y++; }
        work -= x - from;
        backward[offset + k] = x;
        const other = delta - k;
        if (!odd && other >= -d && other <= d && x <= n && y >= 0 && y <= m && x + forward[offset + other] >= n) return [ah - x, bh - y];
      }
    }
    throw new Error('No edit path between two line ranges');
  };

  const ranges: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
  for (let range = ranges.pop(); range; range = ranges.pop()) {
    let [al, ah, bl, bh] = range;
    while (al < ah && bl < bh && a[al] === b[bl]) result[rightKept[bl++]] = leftKept[al++];
    while (al < ah && bl < bh && a[ah - 1] === b[bh - 1]) result[rightKept[--bh]] = leftKept[--ah];
    if (al === ah || bl === bh) continue;
    const split = middle(al, ah, bl, bh);
    if (!split) return null;
    ranges.push([al, split[0], bl, split[1]], [split[0], ah, split[1], bh]);
  }
  return result;
}
