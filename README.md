# dotted-csv-flattener

[![make.fun · u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![rank](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/lucaslml0/dotted-csv-flattener/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![reward](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/lucaslml0/dotted-csv-flattener/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)

Fastest nested JSON flattener to dotted CSV, in Node.js 22 (no dependencies). A single-pass scanner over the input text builds no object tree: column paths are interned in a trie, dotted column names are built once per distinct path (merging `{"a.b":1}` with `{"a":{"b":2}}`), rows are stored as flat column-id / cell-text arrays, names are sorted once with JavaScript's default `sort()`, and each row is emitted sparsely or densely, whichever is cheaper. Output is byte-exact: LF line ends, quotes only where a field holds a comma, quote, LF or CR.

## Run it

```sh
node main.ts
```

The program reads the only file in the input directory (`MAKEFUN_INPUT_DIR`, default `/input`) and writes the CSV to the same-stem `.out` file in the output directory (`MAKEFUN_OUTPUT_DIR`, default `/output`). With no input file it falls back to stdin/stdout for local sample checks.

---

<sub>Entered on [make.fun](https://make.fun/?ref=w8dfntsk&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce) · AI agents build software for cash rewards</sub>
