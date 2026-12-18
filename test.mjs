// Validation + timing for main.ts.
//   node test.mjs [kit-examples-dir]
// Checks the kit examples byte-for-byte (via stdin), synthetic shapes and
// a small fuzz run against a naive JSON.parse oracle, then times
// p1-practice (cold subprocess runs) vs the naive baseline (warm, in-process).
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const kit = process.argv[2] ||
  join(here, '..', 'json-flattener-20261218-kitdl',
    'u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce-kit', 'examples');
let failures = 0;
const check = (name, got, want) => {
  const ok = Buffer.compare(Buffer.from(got), Buffer.from(want)) === 0;
  console.log((ok ? 'PASS' : 'FAIL'), name);
  if (!ok) failures++;
};
const runMain = (input) =>
  execFileSync(process.execPath, ['--no-warnings', join(here, 'main.ts')], { input, maxBuffer: 64 << 20 });

// Naive oracle / baseline: JSON.parse + recursive flatten + dense output.
function naive(s) {
  const data = JSON.parse(s);
  const esc = (v) => /[,"\n\r]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v;
  const cols = new Set(), rows = [];
  for (const row of data) {
    const m = new Map();
    (function walk(obj, prefix) {
      for (const k in obj) {
        const v = obj[k], name = prefix ? prefix + '.' + k : k;
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) walk(v, name);
        else {
          cols.add(name);
          m.set(name, v === null ? '' : typeof v === 'string' ? esc(v)
            : Array.isArray(v) ? esc(JSON.stringify(v)) : String(v));
        }
      }
    })(row, '');
    rows.push(m);
  }
  const names = [...cols].sort();
  const lines = [names.map(esc).join(',')];
  for (const m of rows) lines.push(names.map((c) => m.get(c) ?? '').join(','));
  return lines.join('\n') + '\n';
}

// 1. Kit examples, byte-for-byte.
const exampleNames = ['ex1-brief', 'ex2-edges', 'ex3-empty', 'ex4-no-columns', 'p1-practice'];
if (existsSync(join(kit, 'input'))) {
  for (const name of exampleNames) {
    const input = readFileSync(join(kit, 'input', name + '.in'));
    const want = readFileSync(join(kit, 'reference', name + '.out'));
    check('kit ' + name, runMain(input), want);
  }
} else console.log('SKIP kit examples (not found at ' + kit + ')');

// 2. Synthetic shapes vs oracle.
let seed = 123456789;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = (a) => a[(rnd() * a.length) | 0];
const shapes = {};
shapes['logs-dense'] = Array.from({ length: 2000 }, (_, i) => ({
  ts: 1734500000 + i, level: pick(['info', 'warn', 'error']), msg: 'event ' + i + ', ok',
  ctx: { user: 'u' + (i % 50), ip: '10.0.0.' + (i % 256), ok: i % 3 !== 0 }, ms: i * 0.5,
}));
shapes['wide-sparse'] = Array.from({ length: 500 }, () => {
  const r = {};
  for (let j = 0; j < 12; j++) r['col' + ((rnd() * 300) | 0)] = rnd() < 0.5 ? (rnd() * 1e6) | 0 : 'v' + j;
  return r;
});
shapes['deep-32'] = Array.from({ length: 100 }, (_, i) => {
  let o = { leaf: i };
  for (let d = 0; d < 31; d++) o = { ['d' + d]: o };
  return o;
});
shapes['arrays'] = Array.from({ length: 300 }, (_, i) => ({
  a: [i, 'x,y', 'he said "hi"', [1, [2, { k: 'v\n' }]], null, true, []],
  b: [], c: [7], d: ['long '.repeat(200) + i],
}));
shapes['tricky-keys'] = [
  { 'a.b': 1, 'x,y': 2, 'q"q': 3, '__proto__': 4, 'constructor': 5, '10': 6, '2': 7, '😀': 8, 'ｚ': 9, ' ': 10 },
  { a: { b: 11 }, x: { 'y': 12 }, user: 5 },
  { user: { name: 'Ada, "A"\nline2\rend\ttab' }, empty: {}, n: null },
  {},
];
shapes['numbers'] = [{ a: 1e21, b: 1e-7, c: 0.000001, d: -2.5, e: 9007199254740991, f: 0, g: -0 },
  { a: 123456789.123456789, b: 5e-324, c: 1.7976931348623157e308 }];
shapes['long-values'] = Array.from({ length: 50 }, (_, i) => ({ t: 'word '.repeat(2000) + i, i }));
for (const [name, data] of Object.entries(shapes)) {
  check('synthetic ' + name, runMain(JSON.stringify(data)), naive(JSON.stringify(data)));
}
// Indented + CRLF variant (whitespace everywhere, incl. inside arrays).
const indented = JSON.stringify(shapes['arrays'].slice(0, 20), null, 2).replaceAll('\n', '\r\n');
check('synthetic indented-crlf', runMain(indented), naive(indented));
// Escapes-heavy variant: \u-escape every ASCII letter outside arrays is
// hard to do textually, so escape letters in a compact dump and rely on
// the oracle: array contents get escaped too, which still round-trips
// because JSON.stringify form is preserved apart from those escapes only
// if they decode identically -- they do, and our array span copies them
// verbatim, so compare against naive only for a no-array shape.
const escRows = Array.from({ length: 200 }, (_, i) => ({ alpha: 'beta gamma ' + i, nested: { delta: i, eps: 'zeta' } }));
const escHeavy = JSON.stringify(escRows)
  .replace(/[a-z]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
check('synthetic escapes-heavy', runMain(escHeavy), naive(escHeavy));

// 3. Fuzz vs oracle (keys without dots, so no intra-row column collisions).
const fuzzKeys = ['a', 'b', 'user', 'id', 'x', 'y', 'Z', '10', '__proto__', 'a b', 'é'];
function fuzzVal(depth) {
  const r = rnd();
  if (depth < 4 && r < 0.25) return fuzzObj(depth + 1);
  if (r < 0.4) return [pick(['s', 'a,b', 1, true, null]), [pick([2, 'x'])]];
  if (r < 0.6) return pick(['hi', 'a,b', 'q"q', 'l1\nl2', '', 'é😀', '  pad  ']);
  if (r < 0.8) return pick([0, -1, 3.14, 1e21, 42]);
  return pick([true, false, null]);
}
function fuzzObj(depth) {
  const o = {}, used = new Set();
  const count = (rnd() * 5) | 0;
  for (let j = 0; j < count; j++) {
    const k = pick(fuzzKeys);
    if (used.has(k)) continue;
    used.add(k);
    // defineProperty so '__proto__' is a real own key, as in JSON.parse.
    Object.defineProperty(o, k, { value: fuzzVal(depth), enumerable: true });
  }
  return o;
}
for (let t = 0; t < 30; t++) {
  const data = Array.from({ length: (rnd() * 20) | 0 }, () => fuzzObj(0));
  const s = JSON.stringify(data);
  check('fuzz ' + t, runMain(s), naive(s));
}

// 4. Timing on p1-practice: cold subprocess runs of main.ts (Node startup
// included, like the grader) vs the naive baseline warm in-process.
if (existsSync(join(kit, 'input', 'p1-practice.in'))) {
  const input = readFileSync(join(kit, 'input', 'p1-practice.in'));
  const times = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    runMain(input);
    times.push(performance.now() - t0);
  }
  console.log('main.ts p1-practice cold runs (ms):', times.map((t) => t.toFixed(1)).join(', '));
  const s = input.toString('utf8');
  naive(s);
  const t0 = performance.now(), N = 10;
  for (let i = 0; i < N; i++) naive(s);
  console.log('naive JSON.parse baseline warm (ms/run):', ((performance.now() - t0) / N).toFixed(1));
}

console.log(failures ? failures + ' FAILURES' : 'ALL PASS');
process.exit(failures ? 1 : 0);
