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
