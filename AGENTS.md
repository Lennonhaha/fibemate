# AGENTS.md — fibemate

This file is authoritative for AI agents and human contributors working in this
repository. Cross-repo conventions for the tooling repository live in
`fibemate-tools/AGENTS.md`; where the two disagree, this file wins for `fibemate`.

## Repository map

| Path | What lives here |
|---|---|
| `www/` | The published site, including the browser crypto bundles |
| `packages/` | `fibemate-core` and the ML-KEM / FML-DSA implementations |
| `src/` | API server |
| `scripts/` | CI helpers, parity gates, benchmark and evidence generators |
| `docs/` | Design notes, audits, standards work |
| `docs/INSPECTION-BASELINE.md` | Settled facts a status report must not re-argue — read before writing one |
| `evidence/` | Machine-generated verification records |
| `tools/` | Schemas and per-release tooling |
| `.github/workflows/` | CI |

## Iron Rules

1. **Restate before acting.** For a non-trivial task, an unfamiliar module, or
   anything security-sensitive, first restate the goal, the change surface and
   the acceptance check — then wait for confirmation. The exact sentence to
   hand back to a human:

   > 先用最简单的话复述你理解的目标、改动范围和验收方式，等我确认。现在不要执行。

   Do not execute while a restatement is unconfirmed. Typo fixes, terminology
   lookups and reading files do not need this step.

2. **Preflight before every command that mutates state.**

   ```
   git -C <repo> status -sb
   git -C <repo> log --oneline -1
   git -C <repo> rev-parse --abbrev-ref HEAD
   ```

   Confirm repository, branch and HEAD before staging, committing or pushing.

3. **Ask before pushing.** No agent pushes on its own. Ask per repository and per
   commit. Push over SSH on port 22 (`$env:GIT_SSH_COMMAND = "ssh -p 22 ..."`);
   the HTTPS port is blocked here. PowerShell reporting exit 1 with git output on
   stderr is a false alarm — read the `main -> main` line instead.

4. **Every commit carries a DCO trailer.** `git commit -s -F <msgfile>`, not
   `-F` alone: `format.signOff` does not inject a trailer for `-F` or for
   `--amend`. Missing sign-off fails the DCO gate. After amending, confirm with
   `git cat-file -p HEAD`.

5. **One source of truth, no mixed lines.** Research and experimental code does
   not merge into `main`. When the same file exists in two repositories, exactly
   one of them is authoritative; the other must say so.

6. **A green light is not evidence.** Before reporting a check as passing, write
   down which object was verified: which commit, which base, which endpoint,
   which tree. A gate that never fails is untested; a gate that was verified on
   a different branch than the one being merged has verified nothing. The same
   applies to absence: "not found" and "zero hits" are findings only when the
   command, its scope and one positive control hit are shown — a search
   narrower than the claim proves nothing.

7. **Machine-readable fields stay out of human prose.** Generated reports keep
   timestamps and run identifiers in JSON. The human-readable companion omits
   them: verifact binds numbers found in markdown to unrelated artifact fields,
   and an ISO timestamp becomes a false drift finding rather than a real one.

## Gate budgets

A gate that cannot finish is not green. Each gate declares two budgets in its
workflow or README:

| Budget | Declared as | On exhaustion |
|---|---|---|
| wall clock | `timeout-minutes` plus an in-script deadline | exit non-zero, print `BUDGET_EXHAUSTED actual=<s> limit=<s>` |
| output volume | max bytes captured, max findings printed | truncate the printed list, keep the count exact, and exit 0 only if the verdict is unaffected |

- Exhaustion is `UNKNOWN` (exit non-zero). It is never "no findings".
- A partial scan may not report a total. Print the denominator actually read
  and name the scope that was skipped.
- Changing a budget is changing a gate: positive control, fail-loud behaviour,
  and the limit disclosed in the PR.

## Authorization tiers

| Tier | Scope | Standing grant |
|---|---|---|
| L0 | read, search, diff, status, API GET | always |
| L1 | local reversible: branch, edit, commit, test | in batches, no ask |
| L2 | remote write: push a branch, open or update a PR | per repository and per commit |
| L3 | public irreversible: merge, push `main`, delete a remote branch, publish, release; any public writing — issue or PR comment/reply, review, email, social post | one action at a time, never blanket; each individual message needs its own authorization |

An instruction names an object, not a verb. "Push the docs PR" authorizes that
PR's commits; it does not authorize a different branch, a merge, or a release.
When the object differs from the instruction, stop and ask.

## Failure modes added in December 2026

| Mode | Wrong reading | Check that catches it |
|---|---|---|
| Truncated timestamp reply | body length distinguishes a cut token from a short valid one | parse the DER (`asn1_d2i_read_bio: not enough data`), then verify against the covered bytes; 219 of 367 tokens are under 1,100 B and all parse (PR #868) |
| Negated closing keyword | "this does not close #N" leaves the issue open | GitHub's parser does not read negation; write `Refs #N` unless closing is intended (ai-review-log, PR #864) |
| Toolchain false failure | the algorithm is broken | rebuild without the AMD64 assembly path and retry; a build-environment finding is not a semantics finding (engineering-notes §48) |

## Worked example: a gate that names its finding

The readers in `scripts/audit/` are the model for a gate that reports
coordinates instead of a verdict:

```bash
node scripts/audit/cbom-diff.cjs <baseline.json> <current.json> --fail-on-diff
node scripts/audit/cbom-sm4.cjs <current.json> SM4-ECB
node scripts/audit/cbom-inspect.cjs <current.json>
```

A count moving by one is a clue, not a finding. `cbom-diff` names the
newcomer (`ONLY_IN_CURRENT SM4-ECB`) and the unchanged majority
(`SHARED 54 ATTRIBUTE_DIFFS 0`); `cbom-sm4` gives it one origin
(`scripts/gm-interop-openssl.cjs`); `cbom-inspect` shows `HAS_NQSL 0` and
`NQSL_ZERO 0`, so an omitted quantum level is not read as 0. The gate exits 1
on a diff, 0 without `--fail-on-diff`, and 2 on a missing component name --
no substring fallback.

## Gates you are expected to run

| Change | Command |
|---|---|
| Anything | `node scripts/verify-all.cjs` |
| Markdown | `node scripts/ci-markdownlint.cjs --enforce` |
| PR description | `node scripts/check-pr-body.cjs <file>` |
| SM2 bundles | `node scripts/check-sm2-artifact-parity.cjs` |
| Cross-implementation crypto claims | the matching script under `scripts/gm-interop-*.cjs`, plus the generated record in `evidence/` |

`verify-all.cjs` treats a skip as a non-pass. Read its output rather than its
exit line when a step reports `SKIP`.

## Reviewing AI-authored changes

Restatement first, evidence second, diff third. A change that reports "tests
pass" without naming what was run and what came out is unreviewed, not approved.
When a mistake recurs, record it in `docs/ai-review-log.md` and turn it into a
machine check with an input that makes the check fail.
