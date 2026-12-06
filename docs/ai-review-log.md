# AI review log

A record of mistakes that were made once, so the second occurrence is detected
rather than rediscovered. One row per error label.

How it is used: when a review finds a mistake, look it up here. If the label is
already present, that is the second occurrence — open an issue with
`.github/ISSUE_TEMPLATE/ci-issue.md` and fix the mechanism, not the instance. If
the label is new, add a row while the details are still fresh.

Fix order, cheapest first: architecture, then types, then lint and CI, then
tests, then prose. Every new rule needs an input that makes it fail; a rule that
has only ever been observed passing is untested.

| Error label | First seen | Second seen | Mechanism that now catches it | Status |
|---|---|---|---|---|
| Machine timestamp inside a human-readable report | `evidence` generator, PR #853 | not yet | `scripts/gm-interop-gmssl.cjs` and `scripts/gm-interop-openssl.cjs` keep timestamps in JSON only, with a comment stating why; AGENTS.md Iron Rule 7 | fixed |
| Linter exits non-zero while printing no parseable findings (crashed linter read as a clean tree) | historical | not yet | `scripts/ci-markdownlint.cjs` exits 2 when findings are empty and the linter status is non-zero, and names the three causes | fixed |
| Documentation scope shrinking silently when a path disappears | historical | not yet | `EXPECTED_SCOPE` is a fixed list and a missing path exits 2 instead of being filtered out | fixed |
| Reading `0 findings in 0 file(s)` as "no files were scanned" | this file, first run | today, when the same line printed on a 277-file scope | the summary now reads `0 file(s) with findings; 277 markdown file(s) linted`, and the denominator comes from walking the scope, not from the offender list | fixed |
| Allowlist entry that stops matching after an identifier changes | OSV exception keyed by advisory id | not yet | review the exception list whenever an id changes; an exception is only proof if the tool reports it as applied | open |
| Binding a claim by textual similarity instead of semantic identity | verifact matched a date fragment to `metadata.timestamp` | not yet | AGENTS.md Iron Rule 7; treat `unbound` and `ambiguous` as manual review, never as pass | fixed |
| A green gate that verified a different object than the one shipping | gate run on a nearby commit instead of the merge base | not yet | state the verified coordinates before reporting: commit, base, tree | open |
| Absence claimed from a search narrower than the claim | `cbom-tools` source, while checking whether 1.7 output existed | not yet | state the command and its scope, and show one positive control hit; search a ref by content (`git grep <pattern> <ref>`) rather than filtering a working tree by extension, and print paths so a dependency file cannot pass for project source | fixed |
| A guard placed behind an earlier exit, so it can never fire | today: an empty-scope exit added below the three required `.md` paths, which already fail first | not yet | when adding a guard, name the input that reaches it; if an earlier check always catches that input, the new guard is decoration. Removed rather than kept for looks | fixed |
| A sentence saying it does not close an issue, which closed the issue | PR #864 body: "this does not close #860" — GitHub read `close #860` and closed it on merge, two seconds after `merged_at` | not yet | write `Refs #N` in a PR body; a closing keyword is only written when closing is intended, because "not" is not a negation to that parser. Candidate mechanism: a check that rejects a closing keyword outside a line starting with it | open |

## Backfill note

Rows are indexed by label, not by ticket. Where the original reference is not
recorded, the label is still the trigger: a repeat of the same failure mode is
the signal, and the row gets a real reference at that point. Do not invent
identifiers to make the table look complete.
