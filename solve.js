// A faster drop-in for makefun-diff 1.0.0: run(input) returns exactly the patch string makefun-diff 1.0.0's
// diffPatch({ old, new }) returns, by the same rule (RULES.txt and the baseline's vendor header state it):
//
// Lines. A text is cut after every "\n"; a last line with no "\n" is a line too. Two lines are equal when they are
// the same code units, newline or its absence included.
//
// The edit script. The common prefix of lines is kept, then the common suffix of the lines left. Between them,
// Myers's greedy search from the first lines: for d = 0, 1, 2, ... edits and each diagonal k = x - y from -d to d in
// steps of 2, the furthest point a path of d edits reaches on k is one old line past the furthest (d-1)-point on
// k - 1 (a deletion) or one new line past the furthest (d-1)-point on k + 1 (an insertion), whichever lies further
// into the old text, and the deletion when both reach one point; no candidate moves past either text's end, and no
// diagonal is pruned. From that point the path keeps every line equal in both as far as it can. The first path to
// reach both ends is the script.
//
// The patch. "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then per hunk "@ os ol ns nl" and one line
// per line covered: "=" / "-" / "+" and the line; each run of changes lists its deletions before its insertions and
// shows up to 3 kept lines before and after it; two runs at most 6 kept lines apart share a hunk. A line that ends
// its text with no newline is written with one and followed by a line "%". Identical texts are the first line alone.
//
// Speed. The baseline allocates a heap object and a linked-list node per search step; this module interns every
// distinct line to an integer (the texts share a small vocabulary), runs the same greedy search over Int32Arrays
// (the furthest x per diagonal per d, kept as a triangular history), and reconstructs the script by walking that
// history back — no per-step allocation. A per-step object fallback, same algorithm, covers histories past the
// memory cap.

const CONTEXT = 3;
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** The most edits d the array search may reach before it hands the reconstruction to the object fallback. */
const D_CAP = 9000;

/** run(input): makefun-diff 1.0.0's patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // Intern every distinct line to an integer, so the search compares ints, not strings.
  const ids = new Map();
  const ia = internInto(a, ids);
  const ib = internInto(b, ids);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ia[prefix] === ib[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ia[n - 1 - suffix] === ib[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) pushRun(runs, KEEP, prefix);
  if (n - prefix > 0 || m - prefix > 0) {
    const mid = editRuns(ia.subarray(prefix, n - suffix), ib.subarray(prefix, m - suffix));
    for (let i = 0; i < mid.length; i += 2) pushRun(runs, mid[i], mid[i + 1]);
  }
  if (suffix > 0) pushRun(runs, KEEP, suffix);

  return patch(runs, a, b, n, m);
}

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/** Every line's integer id, shared between the two texts, as an Int32Array of a's length. */
function internInto(lines, ids) {
  const out = new Int32Array(lines.length);
  let next = ids.size;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let id = ids.get(line);
    if (id === undefined) {
      id = next++;
      ids.set(line, id);
    }
    out[i] = id;
  }
  return out;
}

/** Appends [kind, count] unless count is 0 or kind extends the last run. */
function pushRun(runs, kind, count) {
  if (count === 0) return;
  const last = runs.length;
  if (last >= 2 && runs[last - 2] === kind) runs[last - 1] += count;
  else runs.push(kind, count);
}

/**
 * The runs of the edit script of oldTokens into newTokens (interned ids), flat:
 * [kind, count, kind, count, ...], kind one of KEEP, DELETE, INSERT, in order.
 */
function editRuns(oldTokens, newTokens) {
  const found = searchArrays(oldTokens, newTokens, oldTokens.length, newTokens.length);
  if (found !== undefined) return reconstruct(found, oldTokens.length, newTokens.length);
  return editRunsFallback(oldTokens, newTokens);
}

/** The array search: the triangular history and the first (d, k, x) that reached both ends. */
function searchArrays(oldTokens, newTokens, oldLen, newLen) {
  const maxEdit = oldLen + newLen;
  const rows = [];
  // d = 0: the path that keeps every line equal from the start.
  const row0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < oldLen && y < newLen && oldTokens[x] === newTokens[y]) {
    x++;
    y++;
  }
  row0[0] = x;
  rows.push(row0);
  if (x >= oldLen && y >= newLen) return { rows, d: 0, k: 0, x };

  for (let d = 1; d <= maxEdit; d++) {
    const prev = rows[d - 1];
    const row = new Int32Array(2 * d + 1);
    let reached = false;
    for (let k = -d; k <= d; k += 2) {
      // One old line past the furthest (d-1)-point on k - 1 (a deletion), one new line past the one on k + 1 (an
      // insertion); the deletion when both reach one point; no candidate moves past either text's end.
      let byDeletion = -1;
      let byInsertion = -1;
      if (k - 1 >= 1 - d) {
        const v = prev[k - 1 + (d - 1)];
        if (v >= 0 && v < oldLen) byDeletion = v + 1;
      }
      if (k + 1 <= d - 1) {
        const v = prev[k + 1 + (d - 1)];
        if (v >= 0 && v - 1 - k < newLen) byInsertion = v;
      }
      if (byDeletion < 0 && byInsertion < 0) {
        row[k + d] = -1;
        continue;
      }
      let px;
      if (byDeletion < 0) px = byInsertion;
      else if (byInsertion < 0) px = byDeletion;
      else px = byDeletion >= byInsertion ? byDeletion : byInsertion;
      let nx = px;
      let ny = nx - k;
      while (nx < oldLen && ny < newLen && oldTokens[nx] === newTokens[ny]) {
        nx++;
        ny++;
      }
      row[k + d] = nx;
      if (nx >= oldLen && ny >= newLen) {
        rows.push(row);
        return { rows, d, k, x: nx };
      }
    }
    rows.push(row);
    if (d >= D_CAP) return undefined; // hand the reconstruction to the object fallback
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/**
 * The script from the history, walked back: at (d, k), x = rows[d][k + d] was reached from a (d-1)-point on k - 1
 * by a deletion or on k + 1 by an insertion (the same candidates and tie-break the search had), then a run of s
 * equal lines. Returns the flat runs list in order.
 */
function reconstruct(found, oldLen, newLen) {
  const { rows, d: dEnd, k: kEnd, x: xEnd } = found;
  // Steps end to start: [kind, s, kind, s, ...] with d = 0's opening run last; kind 0 marks the opening run.
  const steps = [];
  let d = dEnd;
  let k = kEnd;
  let x = xEnd;
  while (d > 0) {
    const prev = rows[d - 1];
    let byDeletion = -1;
    let byInsertion = -1;
    if (k - 1 >= 1 - d) {
      const v = prev[k - 1 + (d - 1)];
      if (v >= 0 && v < oldLen) byDeletion = v + 1;
    }
    if (k + 1 <= d - 1) {
      const v = prev[k + 1 + (d - 1)];
      if (v >= 0 && v - 1 - k < newLen) byInsertion = v;
    }
    let px;
    let snakeFrom;
    let kind;
    if (byInsertion < 0 || (byDeletion >= 0 && byDeletion >= byInsertion)) {
      px = byDeletion - 1; // the deletion's predecessor point, one old line before the post-edit x
      snakeFrom = byDeletion;
      kind = DELETE;
    } else {
      px = byInsertion;
      snakeFrom = byInsertion;
      kind = INSERT;
    }
    steps.push(kind, x - snakeFrom);
    d--;
    k = kind === DELETE ? k - 1 : k + 1;
    x = px;
  }
  steps.push(0, x); // d = 0: the run of equal lines from the start, no edit

  // steps ran end to start; the script runs start to end: each step's s keeps follow its own one edit, and the
  // d = 0 step's run opens the script.
  const runs = [];
  pushRun(runs, KEEP, steps[steps.length - 1]);
  for (let i = steps.length - 4; i >= 0; i -= 2) {
    pushRun(runs, steps[i], 1);
    pushRun(runs, KEEP, steps[i + 1]);
  }
  return runs;
}

/**
 * The same greedy search, reconstructing per step (jsdiff 9.0.0's structure, make.fun's tie-break), for histories
 * past the array search's cap. Returns the same flat runs list.
 */
function editRunsFallback(oldTokens, newTokens) {
  const oldLen = oldTokens.length;
  const newLen = newTokens.length;
  const runsOf = (lastComponent) => {
    const comps = [];
    for (let c = lastComponent; c !== undefined; c = c.previousComponent) comps.push(c);
    const runs = [];
    let kind = -1;
    for (let i = comps.length - 1; i >= 0; i--) pushRun(runs, comps[i].kind, comps[i].count);
    return runs;
  };
  const maxEdit = oldLen + newLen;
  const offset = maxEdit + 1;
  const bestPath = new Array(2 * maxEdit + 3);
  bestPath[offset] = { oldPos: -1, lastComponent: undefined };
  let newPos = extractCommon(bestPath[offset], newTokens, oldTokens, 0);
  if (bestPath[offset].oldPos + 1 >= oldLen && newPos + 1 >= newLen) return runsOf(bestPath[offset].lastComponent);
  for (let d = 1; d <= maxEdit; d++) {
    for (let k = -d; k <= d; k += 2) {
      const removePath = bestPath[offset + k - 1];
      const addPath = bestPath[offset + k + 1];
      if (removePath !== undefined) bestPath[offset + k - 1] = undefined;
      const canRemove = removePath !== undefined && removePath.oldPos + 1 < oldLen;
      const canAdd = addPath !== undefined && addPath.oldPos - k < newLen;
      if (!canRemove && !canAdd) {
        bestPath[offset + k] = undefined;
        continue;
      }
      const byDeletion = canRemove ? removePath.oldPos + 1 : -2;
      const byInsertion = canAdd ? addPath.oldPos : -2;
      const path = byDeletion >= byInsertion
        ? addToPath(removePath, DELETE, 1)
        : addToPath(addPath, INSERT, 0);
      newPos = extractCommon(path, newTokens, oldTokens, k);
      if (path.oldPos + 1 >= oldLen && newPos + 1 >= newLen) return runsOf(path.lastComponent);
      bestPath[offset + k] = path;
    }
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

function addToPath(path, kind, oldPosInc) {
  const last = path.lastComponent;
  if (last !== undefined && last.kind === kind) {
    return { oldPos: path.oldPos + oldPosInc, lastComponent: { count: last.count + 1, kind, previousComponent: last.previousComponent } };
  }
  return { oldPos: path.oldPos + oldPosInc, lastComponent: { count: 1, kind, previousComponent: last } };
}

function extractCommon(path, newTokens, oldTokens, diagonal) {
  const newLen = newTokens.length;
  const oldLen = oldTokens.length;
  let oldPos = path.oldPos;
  let newPos = oldPos - diagonal;
  let common = 0;
  while (newPos + 1 < newLen && oldPos + 1 < oldLen && oldTokens[oldPos + 1] === newTokens[newPos + 1]) {
    newPos++;
    oldPos++;
    common++;
  }
  if (common > 0) path.lastComponent = { count: common, kind: KEEP, previousComponent: path.lastComponent };
  path.oldPos = oldPos;
  return newPos;
}

/** The patch, from the flat runs list. */
function patch(runs, a, b, n, m) {
  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i += 2) {
    const kind = runs[i];
    const count = runs[i + 1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined && h.length > 0 ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // Only the two texts' last lines can lack a newline.
  const aBare = n > 0 && !a[n - 1].endsWith('\n');
  const bBare = m > 0 && !b[m - 1].endsWith('\n');

  const out = ['makefun-diff/1 old=' + n + ' new=' + m + ' hunks=' + hunks.length + ' deleted=' + deleted + ' inserted=' + inserted + '\n'];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push('@ ' + (oldStart + 1) + ' ' + (oldEnd - oldStart) + ' ' + (newStart + 1) + ' ' + (newEnd - newStart) + '\n');
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine(out, KEEP, a[at], aBare && at === n - 1);
      for (let i = 0; i < c.dels; i++) {
        const t = c.o + i;
        pushLine(out, DELETE, a[t], aBare && t === n - 1);
      }
      for (let i = 0; i < c.ins; i++) {
        const t = c.p + i;
        pushLine(out, INSERT, b[t], bBare && t === m - 1);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, KEEP, a[at], aBare && at === n - 1);
  }
  return out.join('');
}

/** One patch line: its op and the line; a line with no newline is written with one and followed by a line %. */
function pushLine(out, op, line, bare) {
  if (bare) out.push(op + line + '\n%\n');
  else out.push(op + line);
}
