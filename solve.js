const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

function tokenize(text) {
  if (text.length === 0) return [];
  const lines = [];
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    if (nl === -1) {
      lines.push(text.slice(pos));
      break;
    }
    lines.push(text.slice(pos, nl + 1));
    pos = nl + 1;
  }
  return lines;
}

function editRuns(oldIds, newIds, oldStart, oldEnd, newStart, newEnd) {
  const oldLen = oldEnd - oldStart;
  const newLen = newEnd - newStart;
  if (oldLen === 0 && newLen === 0) return [];
  if (oldLen === 0) return [{ kind: INSERT, count: newLen }];
  if (newLen === 0) return [{ kind: DELETE, count: oldLen }];

  const maxEdit = oldLen + newLen;
  const size = 2 * maxEdit + 3;
  const offset = maxEdit + 1;

  const v = new Int32Array(size);
  v.fill(-2);
  const head = new Int32Array(size);
  head.fill(-1);

  let cap = Math.max(1024, maxEdit * 4);
  let nodeKind = new Uint8Array(cap);
  let nodeCount = new Int32Array(cap);
  let nodePrev = new Int32Array(cap);
  let nextNode = 0;

  function grow() {
    const newCap = cap * 2;
    const nk = new Uint8Array(newCap);
    nk.set(nodeKind);
    nodeKind = nk;
    const nc = new Int32Array(newCap);
    nc.set(nodeCount);
    nodeCount = nc;
    const np = new Int32Array(newCap);
    np.set(nodePrev);
    nodePrev = np;
    cap = newCap;
  }

  function pushNode(kind, count, prev) {
    if (prev !== -1 && nodeKind[prev] === kind) {
      if (nextNode >= cap) grow();
      const id = nextNode++;
      nodeKind[id] = kind;
      nodeCount[id] = nodeCount[prev] + count;
      nodePrev[id] = nodePrev[prev];
      return id;
    }
    if (nextNode >= cap) grow();
    const id = nextNode++;
    nodeKind[id] = kind;
    nodeCount[id] = count;
    nodePrev[id] = prev;
    return id;
  }

  function buildRuns(lastId) {
    const runs = [];
    for (let c = lastId; c !== -1; c = nodePrev[c]) {
      runs.push({ kind: nodeKind[c], count: nodeCount[c] });
    }
    runs.reverse();
    return runs;
  }

  // d = 0
  let op = -1;
  let np = -1;
  let common = 0;
  while (op + 1 < oldLen && np + 1 < newLen && oldIds[oldStart + op + 1] === newIds[newStart + np + 1]) {
    op++;
    np++;
    common++;
  }
  let h0 = common > 0 ? pushNode(KEEP, common, -1) : -1;
  if (op + 1 >= oldLen && np + 1 >= newLen) return buildRuns(h0);
  v[offset] = op;
  head[offset] = h0;

  for (let d = 1; d <= maxEdit; d++) {
    for (let k = -d; k <= d; k += 2) {
      const idx = offset + k;
      const remOp = v[idx - 1];
      const remHead = head[idx - 1];
      const addOp = v[idx + 1];
      const addHead = head[idx + 1];
      v[idx - 1] = -2;

      const canRemove = remOp !== -2 && remOp + 1 < oldLen;
      const canAdd = addOp !== -2 && addOp - k < newLen;
      if (!canRemove && !canAdd) {
        v[idx] = -2;
        continue;
      }

      const byDeletion = canRemove ? remOp + 1 : -2;
      const byInsertion = canAdd ? addOp : -2;
      let curOp;
      let curHead;
      if (byDeletion >= byInsertion) {
        curOp = remOp + 1;
        curHead = pushNode(DELETE, 1, remHead);
      } else {
        curOp = addOp;
        curHead = pushNode(INSERT, 1, addHead);
      }

      let curNp = curOp - k;
      let c = 0;
      while (curOp + 1 < oldLen && curNp + 1 < newLen && oldIds[oldStart + curOp + 1] === newIds[newStart + curNp + 1]) {
        curOp++;
        curNp++;
        c++;
      }
      if (c > 0) curHead = pushNode(KEEP, c, curHead);
      if (curOp + 1 >= oldLen && curNp + 1 >= newLen) return buildRuns(curHead);
      v[idx] = curOp;
      head[idx] = curHead;
    }
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

function formatLine(prefix, line) {
  return line.endsWith('\n') ? `${prefix}${line}` : `${prefix}${line}\n%\n`;
}

export function run(input) {
  const oldTokens = tokenize(input.old);
  const newTokens = tokenize(input.new);
  const oldLen = oldTokens.length;
  const newLen = newTokens.length;

  let prefix = 0;
  const minLen = oldLen < newLen ? oldLen : newLen;
  while (prefix < minLen && oldTokens[prefix] === newTokens[prefix]) prefix++;

  let suffix = 0;
  while (suffix < minLen - prefix && oldTokens[oldLen - 1 - suffix] === newTokens[newLen - 1 - suffix]) suffix++;

  const midOldLen = oldLen - prefix - suffix;
  const midNewLen = newLen - prefix - suffix;

  let runs;
  if (midOldLen === 0 && midNewLen === 0) {
    return `${FORMAT} old=${oldLen} new=${newLen} hunks=0 deleted=0 inserted=0\n`;
  }

  const map = new Map();
  let nextId = 1;
  const oldIds = new Int32Array(midOldLen);
  for (let i = 0; i < midOldLen; i++) {
    const s = oldTokens[prefix + i];
    let id = map.get(s);
    if (id === undefined) {
      id = nextId++;
      map.set(s, id);
    }
    oldIds[i] = id;
  }
  const newIds = new Int32Array(midNewLen);
  for (let i = 0; i < midNewLen; i++) {
    const s = newTokens[prefix + i];
    let id = map.get(s);
    if (id === undefined) {
      id = nextId++;
      map.set(s, id);
    }
    newIds[i] = id;
  }

  const midRuns = editRuns(oldIds, newIds, 0, midOldLen, 0, midNewLen);
  runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of midRuns) {
    if (runs.length > 0 && runs[runs.length - 1].kind === r.kind) {
      runs[runs.length - 1].count += r.count;
    } else {
      runs.push(r);
    }
  }
  if (suffix > 0) {
    if (runs.length > 0 && runs[runs.length - 1].kind === KEEP) {
      runs[runs.length - 1].count += suffix;
    } else {
      runs.push({ kind: KEEP, count: suffix });
    }
  }

  // Group into hunks
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === DELETE) deleted += r.count;
    else if (r.kind === INSERT) inserted += r.count;
  }

  if (deleted === 0 && inserted === 0) {
    return `${FORMAT} old=${oldLen} new=${newLen} hunks=0 deleted=0 inserted=0\n`;
  }

  const hunks = [];
  let oi = 0;
  let ni = 0;
  let curHunk = null;

  for (let idx = 0; idx < runs.length; ) {
    const r = runs[idx];
    if (r.kind === KEEP) {
      if (curHunk === null) {
        oi += r.count;
        ni += r.count;
      } else {
        const hasMoreChanges = idx + 1 < runs.length;
        if (hasMoreChanges && r.count <= CONTEXT * 2) {
          for (let c = 0; c < r.count; c++) {
            curHunk.lines.push(formatLine('=', oldTokens[oi + c]));
          }
          curHunk.ol += r.count;
          curHunk.nl += r.count;
        } else {
          const tail = r.count < CONTEXT ? r.count : CONTEXT;
          for (let c = 0; c < tail; c++) {
            curHunk.lines.push(formatLine('=', oldTokens[oi + c]));
          }
          curHunk.ol += tail;
          curHunk.nl += tail;
          hunks.push(curHunk);
          curHunk = null;
        }
        oi += r.count;
        ni += r.count;
      }
      idx++;
    } else {
      if (curHunk === null) {
        const prevKeep = idx > 0 && runs[idx - 1].kind === KEEP ? Math.min(CONTEXT, runs[idx - 1].count) : 0;
        curHunk = {
          os: oi - prevKeep + 1,
          ol: prevKeep,
          ns: ni - prevKeep + 1,
          nl: prevKeep,
          lines: [],
        };
        for (let c = prevKeep; c > 0; c--) {
          curHunk.lines.push(formatLine('=', oldTokens[oi - c]));
        }
      }
      let delCount = 0;
      let insCount = 0;
      while (idx < runs.length && runs[idx].kind !== KEEP) {
        if (runs[idx].kind === DELETE) delCount += runs[idx].count;
        else insCount += runs[idx].count;
        idx++;
      }
      for (let c = 0; c < delCount; c++) {
        curHunk.lines.push(formatLine('-', oldTokens[oi + c]));
      }
      for (let c = 0; c < insCount; c++) {
        curHunk.lines.push(formatLine('+', newTokens[ni + c]));
      }
      curHunk.ol += delCount;
      curHunk.nl += insCount;
      oi += delCount;
      ni += insCount;
    }
  }
  if (curHunk !== null) hunks.push(curHunk);

  const out = [`${FORMAT} old=${oldLen} new=${newLen} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    out.push(`@ ${h.os} ${h.ol} ${h.ns} ${h.nl}\n`);
    for (const l of h.lines) out.push(l);
  }
  return out.join('');
}
