# CBOM audit tools

Four small readers for a CycloneDX CBOM. They exist because "the component
count moved by one" is a fact, not an explanation: the report has to be read
before the delta can be attributed.

They are deliberately not a gate. They print coordinates; a gate that needs a
verdict should call `cbom-diff.cjs --fail-on-diff` and report the names.

## Usage

```text
node scripts/audit/cbom-analyze.cjs <cbom.json> [--out-dir <dir>]
node scripts/audit/cbom-inspect.cjs <cbom.json>
node scripts/audit/cbom-diff.cjs <baseline.json> <current.json> [--fail-on-diff]
node scripts/audit/cbom-sm4.cjs <cbom.json> [component-name]
```

`component-name` defaults to `SM4-ECB`.

Exit codes: `0` report printed, `1` difference found and `--fail-on-diff` was
set, `2` usage/parse error or no exact component match.

## What each one answers

| Tool | Question | Signal that matters |
|---|---|---|
| `cbom-analyze` | What is in this report? | totals, `WITH_CRYPTO`, primitive histogram, per-component rows |
| `cbom-inspect` | How does it encode absence? | `HAS_NQSL`, `NQSL_ZERO`, `NQSL_STATE`; a zero must never stand for "not assessed" |
| `cbom-diff` | What changed between two runs? | names only in baseline/current, and signature changes for shared names |
| `cbom-sm4` | Where does one component come from? | occurrence count, per-file grouping, full properties |

## Reading rules

1. **Counts are clues, not conclusions.** A total can stay the same while one
   name is replaced by another. Compare names and signatures, not just totals.
2. **Absence is a finding only with a positive control.** `HAS_NQSL 0` means
   the field is omitted everywhere; it does not mean the level is 0. Print the
   key list and one sample so the shape is visible.
3. **One new component needs one origin.** Group occurrences by file before
   accepting an explanation; "the scanner changed" and "the tree changed" are
   different verdicts with the same count delta.
4. **Do not hard-code report paths.** Every tool takes its input as an
   argument. Nightly artifacts live in dated directories.

## Worked example

Nightly report `47507933963` had one more component than the pinned `r033`
baseline. `cbom-diff` named the newcomer (`SM4-ECB`); `cbom-sm4` showed a
single originating file (`scripts/gm-interop-openssl.cjs`); `cbom-inspect`
showed `HAS_NQSL 0` with every component omitting the field, so the new
component did not fabricate a level of 0. Three scripts, three independent
coordinates, one attribution.
