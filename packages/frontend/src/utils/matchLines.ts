/** The steps one matching may take; past them it gives up (under about a second and a half on 500 KiB). */
const MATCH_WORK_LIMIT = 20_000_000;

/** A block neither side has matched yet: lines `al` to `ah` of one, `bl` to `bh` of the other. */
type Range = [al: number, ah: number, bl: number, bh: number];

/** The blocks left between the lines already matched within a range. */
function gaps(result: Int32Array, [al, ah, bl, bh]: Range): Range[] {
  const found: Range[] = [];
  let a = al;
  let b = bl;
  for (let index = bl; index < bh; index++) {
    if (result[index] < 0) continue;
    found.push([a, result[index], b, index]);
    a = result[index] + 1;
    b = index + 1;
  }
  found.push([a, ah, b, bh]);
  return found;
}

/** The longest run of pairs (given in the order of `after`) whose lines of `before` are in order too. */
function inOrder(pairs: ReadonlyArray<[before: number, after: number]>): Array<[number, number]> {
  // `ends[n]`: the pair that ends the best run of n + 1 found so far.
  const ends: number[] = [];
  const previous = pairs.map(() => -1);
  pairs.forEach(([line], index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const half = (low + high) >> 1;
      if (pairs[ends[half]][0] < line) low = half + 1;
      else high = half;
    }
    if (low > 0) previous[index] = ends[low - 1];
    ends[low] = index;
  });
  const run: Array<[number, number]> = [];
  for (let index = ends.at(-1) ?? -1; index >= 0; index = previous[index]) run.push(pairs[index]);
  return run;
}

/**
 * For each line of `after`, the index of the line of `before` it is, unchanged, or -1. Decided in this order, each
 * within what the one before left, after the equal head and tail:
 * 1. in a block of as many lines on both sides, lines read once that are at the same place,
 * 2. lines that each side has exactly once, as far as their order holds,
 * 3. in such a block, the other equal lines at the same place,
 * 4. the longest common run of lines (Myers, in linear space).
 * `null` when the two differ too much to tell within the work limit.
 */
export function matchLines(before: readonly string[], after: readonly string[]): Int32Array | null {
  const ids = new Map<string, number>();
  const left = before.map((line) => {
    let id = ids.get(line);
    if (id === undefined) ids.set(line, id = ids.size);
    return id;
  });
  const right = after.map((line) => ids.get(line) ?? -1);
  const result = new Int32Array(after.length).fill(-1);

  let low = 0;
  let leftHigh = left.length;
  let rightHigh = right.length;
  while (low < leftHigh && low < rightHigh && left[low] === right[low]) { result[low] = low; low++; }
  while (leftHigh > low && rightHigh > low && left[leftHigh - 1] === right[rightHigh - 1]) result[--rightHigh] = --leftHigh;
  const middle: Range = [low, leftHigh, low, rightHigh];

  /** Where each line that a side has once is; -2 for one it has more often. */
  const only = (lines: readonly number[]) => {
    const places = new Map<number, number>();
    lines.forEach((id, index) => places.set(id, places.has(id) ? -2 : index));
    return places;
  };
  const leftOnce = only(left);
  const rightOnce = only(right);
  const once = (id: number) => (leftOnce.get(id) ?? -2) >= 0 && (rightOnce.get(id) ?? -2) >= 0;

  /** Matches equal lines at the same place of a block that is as long on both sides. */
  const inPlace = (wanted: (id: number) => boolean) => {
    if (leftHigh !== rightHigh) return;
    for (const [al, ah, bl, bh] of gaps(result, middle)) {
      for (let index = Math.max(al, bl); index < Math.min(ah, bh); index++) {
        if (left[index] === right[index] && wanted(left[index])) result[index] = index;
      }
    }
  };
  inPlace(once);
  for (const [al, ah, bl, bh] of gaps(result, middle)) {
    const pairs: Array<[number, number]> = [];
    for (let index = bl; index < bh; index++) {
      const place = leftOnce.get(right[index]) ?? -1;
      if (place >= al && place < ah && (rightOnce.get(right[index]) ?? -1) === index) pairs.push([place, index]);
    }
    for (const [a, b] of inOrder(pairs)) result[b] = a;
  }
  // Only now the lines said more than once: a brace that happens to be at its place must not cut off a line read once.
  inPlace(() => true);

  const present = new Set(right);
  // A line only one side has can match nothing: left out, a rewrite costs next to nothing.
  const leftKept = [...left.keys()].filter((index) => present.has(left[index]));
  const rightKept = [...right.keys()].filter((index) => right[index] >= 0);
  const a = Int32Array.from(leftKept, (index) => left[index]);
  const b = Int32Array.from(rightKept, (index) => right[index]);
  const forward = new Int32Array(a.length + b.length + 4);
  const backward = new Int32Array(a.length + b.length + 4);
  let work = MATCH_WORK_LIMIT;

  /** A point of a shortest edit path between the two ranges, from both ends at once. */
  const split = (al: number, ah: number, bl: number, bh: number): [number, number] | null => {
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

  // In the positions of the kept lines; the gaps come in order, so both ends only ever move forward.
  const ranges: Range[] = [];
  let leftAt = 0;
  let rightAt = 0;
  const keptUpTo = (kept: readonly number[], from: number, line: number) => {
    let index = from;
    while (index < kept.length && kept[index] < line) index++;
    return index;
  };
  for (const [al, ah, bl, bh] of gaps(result, middle)) {
    leftAt = keptUpTo(leftKept, leftAt, al);
    rightAt = keptUpTo(rightKept, rightAt, bl);
    ranges.push([leftAt, keptUpTo(leftKept, leftAt, ah), rightAt, keptUpTo(rightKept, rightAt, bh)]);
  }
  for (let range = ranges.pop(); range; range = ranges.pop()) {
    let [al, ah, bl, bh] = range;
    while (al < ah && bl < bh && a[al] === b[bl]) result[rightKept[bl++]] = leftKept[al++];
    while (al < ah && bl < bh && a[ah - 1] === b[bh - 1]) result[rightKept[--bh]] = leftKept[--ah];
    if (al === ah || bl === bh) continue;
    const point = split(al, ah, bl, bh);
    if (!point) return null;
    ranges.push([al, point[0], bl, point[1]], [point[0], ah, point[1], bh]);
  }
  return result;
}
