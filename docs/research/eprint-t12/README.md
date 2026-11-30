# T12 — ePrint draft

LaTeX skeleton for the Falcon-512 secret-key decode timing evaluation.
Numbers are **not** invented here: they come from
`docs/research/falcon-keydecode-t12-report.md`, which was produced by
`scripts/falcon-decode-tvla.cjs --mode=full`. If a number in the paper is ever
changed, it has to be re-derived from a run, not edited by hand.

## Build

```bash
cd docs/research/eprint-t12
pdflatex -interaction=nonstopmode main.tex
bibtex main
pdflatex -interaction=nonstopmode main.tex
pdflatex -interaction=nonstopmode main.tex
```

Verified with MiKTeX 25.12: 5 pages, no undefined citations or references, no
overfull-hbox errors that block output. Build artifacts (`main.pdf`, `.aux`,
`.log`, `.bbl`, `.blg`, `.out`) are gitignored.

## Why `article` and not `iacrtrans.cls`

Two separate things are easy to conflate:

- **ePrint submission** takes a PDF. It does not require an IACR class file.
- **IACR journal submission** (ToSC / TCHES / Communications in Cryptology)
  does require the IACR class — and `iacrtrans.cls` has been superseded by
  `iacrj.cls`, which in turn depends on `metacapture.sty`.

This draft therefore uses `article` so it compiles on a bare TeX installation
with no vendored class files. Switching to `iacrj` is a submission-time
decision: replace `\documentclass[11pt,a4paper]{article}` with
`\documentclass[submission]{iacrj}` and adjust the author block, not the
content.

We deliberately do **not** vendor `iacrtrans.cls` / `iacrj.cls` into this
repository. An unverified third-party class file checked into a security
project is a supply-chain liability, and every number in the paper is
reproducible without it.

## What is already written (and should not be softened)

| Section | State |
|---|---|
| Abstract | final for this draft — carries the 2.5 µs bound and the "branch never taken on legal keys" caveat |
| §1 Introduction | final — disclosure paragraph pins DOI `10.5281/zenodo.24686072` |
| §2 Decode path | final |
| §3 Protocol | final — Table 1 is the protocol at a glance |
| §4 Results | final — Table 2 is the three-run primary result |
| §5 Controls | final — L1-10 / L1-1 / flat, plus the rejected pair-trimming shortcut |
| §6 Discussion | final — includes the TVLA comparison and the non-transfer paragraph |
| §7 Availability, Ethics | final |

## Still to write before submission

1. **Related work specifics** — currently only TVLA is cited. A submission
   needs the concrete prior work on Falcon key decode and on JSON/JS timing
   evaluation. Only add citations that have been read; the earlier attempt to
   cite ePrint reports by number alone produced two entries whose identity
   could not be verified, and those were dropped rather than guessed.
2. **Appendix A: per-run tables** — the full per-position output lives in the
   report; a submission version wants it as an appendix, at least for the top
   positions.
3. **ePrint metadata** — keywords (side-channel analysis, timing, Falcon,
   leakage assessment), ACM class if requested, and the licence line.
4. **Figures** — optional. A plot of the null distribution against the
   $t(\mathrm{df}=1{,}799)$ density would make the pair-trimming rejection
   legible; the numbers for it are in §7.1 of the report.

## Invariants

These sentences exist to stop the paper from drifting into overclaim, and each
one was added because a weaker draft said something that could not be defended:

- "no single-coefficient timing effect of 2.5 µs or larger" — always with the
  size and the sample count. Never "no timing leak".
- "the branch does not run on the legal input distribution" — never "the
  branch is constant time".
- "JavaScript under a JIT is not native code and is not a Cortex-M4" — the
  non-transfer paragraph stays.
- "It reports a bounded null, not a vulnerability" — the ethics line stays.
