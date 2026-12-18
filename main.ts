// Fastest Nested JSON Flattener to Dotted CSV
// Single-pass scanner over the input text: no object tree is built.
// Column paths are interned in a trie (one Map per distinct path prefix),
// so a leaf only pays one short-key Map lookup; the dotted column name is
// built once per distinct path and resolved through a name->id map (which
// also merges {"a.b":1} with {"a":{"b":2}}). Rows are stored as flat
// [columnId] / [cellText] arrays; at the end names are sorted once with
// the default sort() and each row is emitted sparsely (comma runs between
// filled cells) or densely (fill+join) when that is cheaper.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const ESC = new Array(128).fill('');
ESC[34] = '"'; ESC[92] = '\\'; ESC[47] = '/'; ESC[98] = '\b';
ESC[102] = '\f'; ESC[110] = '\n'; ESC[114] = '\r'; ESC[116] = '\t';

// Quote a decoded field exactly when it holds , " LF or CR.
function escCell(v) {
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c === 44 || c === 34 || c === 10 || c === 13)
      return '"' + v.replaceAll('"', '""') + '"';
  }
  return v;
}

function flatten(s) {
  const n = s.length;
  let i = 0;
  // Monotonic caches: the parse position only moves forward, so the next
  // backslash / comma position can be cached and refreshed by a forward
  // indexOf whose scans are disjoint over the whole run. This tells us
  // whether a string token contains an escape (or a raw comma) without
  // rescanning it, and never scans past the token into later input.
  let nextBs = s.indexOf('\\');
  let nextComma = s.indexOf(',');
  const names = [], nameToId = new Map();
  const childMaps = [new Map()], nodeId = [-1], nodePath = [''];
  const allCols = [], allVals = [], starts = [0];

  // Decode a string token starting at i (opening quote) that is known to
  // contain at least one escape. Advances i past the closing quote.
  function decodeStr() {
    let out = '', seg = i + 1, j = i + 1;
    for (;;) {
      const c = s.charCodeAt(j);
      if (c === 92) { // backslash
        out += s.slice(seg, j);
        const e = s.charCodeAt(j + 1);
        if (e === 117) { // \uXXXX (surrogate pairs append as two units)
          let v = 0;
          for (let k = 0; k < 4; k++) {
            const h = s.charCodeAt(j + 2 + k);
            v = (v << 4) | (h - (h >= 97 ? 87 : h >= 65 ? 55 : 48));
          }
          out += String.fromCharCode(v);
          j += 6;
        } else {
          out += ESC[e];
          j += 2;
        }
        seg = j;
      } else if (c === 34) break;
      else j++;
    }
    out += s.slice(seg, j);
    i = j + 1;
    return out;
  }

  // Parse a JSON string at i, returning its decoded text.
  function parseStr() {
    const start = i + 1;
    const q = s.indexOf('"', start);
    if (nextBs >= 0 && nextBs < start) nextBs = s.indexOf('\\', start);
    if (nextBs < 0 || nextBs > q) { i = q + 1; return s.slice(start, q); }
    return decodeStr();
  }

  function leaf(node, cell) {
    let id = nodeId[node];
    if (id < 0) {
      const name = nodePath[node];
      id = nameToId.get(name);
      if (id === undefined) {
        id = names.length;
        nameToId.set(name, id);
        names.push(name);
      }
      nodeId[node] = id;
    }
    allCols.push(id);
    allVals.push(cell);
  }

  // Array cell: JSON.stringify(array). Inside arrays the input is already
  // in JSON.stringify form apart from inter-token whitespace (and no
  // integer-like keys), so the compact text is the raw span with
  // whitespace outside strings stripped. String contents are jumped over
  // with indexOf so long strings inside arrays stay cheap.
  function parseArray(node) {
    const start = i;
    let depth = 0, hasComma = false, hasQuote = false;
    let segs = null, segStart = i;
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 34) { // string inside array: jump to its closing quote
        hasQuote = true;
        const strStart = i + 1;
        let pos = strStart, q;
        for (;;) {
          q = s.indexOf('"', pos);
          if (nextBs >= 0 && nextBs < pos) nextBs = s.indexOf('\\', pos);
          if (nextBs < 0 || nextBs > q) break;
          pos = nextBs + (s.charCodeAt(nextBs + 1) === 117 ? 6 : 2);
        }
        if (!hasComma) {
          if (nextComma >= 0 && nextComma < strStart)
            nextComma = s.indexOf(',', strStart);
          if (nextComma >= 0 && nextComma < q) hasComma = true;
        }
        i = q + 1;
        continue;
      }
      if (c === 44) { hasComma = true; i++; continue; }
      if (c === 91 || c === 123) { depth++; i++; continue; }
      if (c === 93 || c === 125) {
        depth--; i++;
        if (depth === 0) break;
        continue;
      }
      if (c <= 32) { // inter-token whitespace: strip it
        if (segs === null) segs = [];
        if (segStart < i) segs.push(s.slice(segStart, i));
        while (s.charCodeAt(i) <= 32) i++;
        segStart = i;
        continue;
      }
      i++;
    }
    let text;
    if (segs === null) text = s.slice(start, i);
    else {
      if (segStart < i) segs.push(s.slice(segStart, i));
      text = segs.join('');
    }
    // Compact JSON text can only need CSV quoting for , or " .
    if (hasQuote) text = '"' + text.replaceAll('"', '""') + '"';
    else if (hasComma) text = '"' + text + '"';
    leaf(node, text);
  }

  function parseValue(node) {
    const c = s.charCodeAt(i);
    if (c === 123) { parseObject(node); return; } // {
    if (c === 34) { // string
      const start = i + 1;
      const q = s.indexOf('"', start);
      if (nextBs >= 0 && nextBs < start) nextBs = s.indexOf('\\', start);
      if (nextBs < 0 || nextBs > q) {
        // No escapes: a raw comma is the only character that can force
        // quoting (quote/LF/CR cannot appear unescaped in a JSON string).
        if (nextComma >= 0 && nextComma < start)
          nextComma = s.indexOf(',', start);
        i = q + 1;
        const raw = s.slice(start, q);
        leaf(node, nextComma >= 0 && nextComma < q ? '"' + raw + '"' : raw);
      } else {
        leaf(node, escCell(decodeStr()));
      }
      return;
    }
    if (c === 91) { parseArray(node); return; } // [
    if (c === 116) { i += 4; leaf(node, 'true'); return; }
    if (c === 102) { i += 5; leaf(node, 'false'); return; }
    if (c === 110) { i += 4; leaf(node, ''); return; } // null
    // Number: input is already in JSON.stringify form, copy the raw token.
    const start = i;
    while (i < n) {
      const d = s.charCodeAt(i);
      if ((d >= 48 && d <= 57) || d === 45 || d === 43 || d === 46 ||
          d === 101 || d === 69) i++;
      else break;
    }
    leaf(node, s.slice(start, i));
  }

  function parseObject(node) {
    i++; // {
    while (s.charCodeAt(i) <= 32) i++;
    if (s.charCodeAt(i) === 125) { i++; return; } // empty object: no column
    const cmap = childMaps[node];
    for (;;) {
      const k = parseStr();
      while (s.charCodeAt(i) <= 32) i++;
      i++; // :
      while (s.charCodeAt(i) <= 32) i++;
      let child = cmap.get(k);
      if (child === undefined) {
        child = childMaps.length;
        cmap.set(k, child);
        childMaps.push(new Map());
        nodeId.push(-1);
        nodePath.push(node === 0 ? k : nodePath[node] + '.' + k);
      }
      parseValue(child);
      while (s.charCodeAt(i) <= 32) i++;
      if (s.charCodeAt(i) === 44) {
        i++;
        while (s.charCodeAt(i) <= 32) i++;
        continue;
      }
      i++; // }
      return;
    }
  }

  while (s.charCodeAt(i) <= 32) i++;
  i++; // [
  while (s.charCodeAt(i) <= 32) i++;
  if (s.charCodeAt(i) !== 93) { // not ]
    for (;;) {
      parseObject(0);
      starts.push(allCols.length);
      while (s.charCodeAt(i) <= 32) i++;
      if (s.charCodeAt(i) === 44) {
        i++;
        while (s.charCodeAt(i) <= 32) i++;
        continue;
      }
      break;
    }
  }

  const sortedNames = names.slice().sort(); // JS default (UTF-16) order
  const rank = new Array(names.length);
  for (let r = 0; r < sortedNames.length; r++)
    rank[nameToId.get(sortedNames[r])] = r;
  const C = names.length;
  const commas = []; // lazily built comma runs, indexed by length
  const parts = [sortedNames.map(escCell).join(','), '\n'];
  for (let r = 0; r + 1 < starts.length; r++) {
    const a = starts[r], b = starts[r + 1];
    if (C <= 48 || (b - a > 48 && C <= (b - a) * 16)) {
      // Dense row: fill + join beats sorting many filled cells.
      const arr = new Array(C).fill('');
      for (let j = a; j < b; j++) arr[rank[allCols[j]]] = allVals[j];
      parts.push(arr.join(','), '\n');
      continue;
    }
    // Sparse row: insertion-sort the few filled cells by column rank,
    // then emit comma runs for the empty cells between them.
    for (let j = a + 1; j < b; j++) {
      const c = allCols[j], v = allVals[j], rk = rank[c];
      let t = j - 1;
      while (t >= a && rank[allCols[t]] > rk) {
        allCols[t + 1] = allCols[t];
        allVals[t + 1] = allVals[t];
        t--;
      }
      allCols[t + 1] = c;
      allVals[t + 1] = v;
    }
    if (a === b) {
      if (C > 1) {
        let cm = commas[C - 1];
        if (cm === undefined) cm = commas[C - 1] = ','.repeat(C - 1);
        parts.push(cm);
      }
    } else {
      let prev = 0;
      for (let j = a; j < b; j++) {
        const rk = rank[allCols[j]];
        const gap = rk - prev;
        let cm = commas[gap];
        if (cm === undefined) cm = commas[gap] = ','.repeat(gap);
        parts.push(cm, allVals[j]);
        prev = rk;
      }
      const tail = C - 1 - prev;
      let cm = commas[tail];
      if (cm === undefined) cm = commas[tail] = ','.repeat(tail);
      parts.push(cm);
    }
    parts.push('\n');
  }
  return parts.join('');
}

let inputFile = null;
try {
  const files = readdirSync('/input');
  const f = files.find((x) => x.endsWith('.in')) || files[0];
  if (f) inputFile = f;
} catch { /* no /input: fall back to stdin/stdout for local testing */ }

if (inputFile) {
  const out = flatten(readFileSync('/input/' + inputFile, 'utf8'));
  const id = inputFile.endsWith('.in') ? inputFile.slice(0, -3) : inputFile;
  writeFileSync('/output/' + id + '.out', out);
} else {
  process.stdout.write(flatten(readFileSync(0, 'utf8')));
}
