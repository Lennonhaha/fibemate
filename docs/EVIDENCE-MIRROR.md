# Evidence mirror: `docs/tsa/` and `www/docs/tsa/`

This document defines the rule that keeps the canonical evidence tree and the
published mirror from drifting apart. The gate that enforces it is
`scripts/sync-www-tsa.cjs`; the exception ledger is `docs/MIRROR-PINS.json`.

## 1. Which tree is the source?

- `docs/tsa/` is the **only human-editable evidence tree**. Every new sealed
  artifact is written here first.
- `www/docs/tsa/` is the **published mirror**. It is served by nginx from
  `/opt/fibemate/current/www/docs/tsa/` and is **deliberately a superset**:
  since PR #399 some tokens were minted directly into `www` and never existed
  under `docs/`.

As of 2026-12-07 the counts are:

| Tree | Files |
| --- | ---: |
| `docs/tsa/` | 276 |
| `www/docs/tsa/` | 491 |
| Only in `docs/` | 0 |
| Only in `www/` | 215 (137 of them `.tsr`) |

The rule is therefore **not** "the two trees must have the same file count".
It is: every file in `docs/tsa/` must exist in `www/docs/tsa/` with the same
bytes, except for the pins listed below. Files that exist only in `www/` are
published tokens and must never be deleted by this gate.

## 2. The seven historical byte differences

The gate found **seven** byte differences, not five. Five are served files whose
canonical copy gained a ` ```text ` language hint after the published copy was
written. The other two are `.sh` scripts that nginx refuses with 403, so their
bytes never reach a client and `check-live` only verifies the refusal, not the
bytes. That is why the two `.sh` differences were invisible before this gate.

| Path (relative to `docs/tsa/`) | Delivery | Why it differs |
| --- | --- | --- |
| `2026-06-25/hardware/ntt-pipeline-v1.3-report.md` | served | canonical gained a ` ```text ` language hint |
| `2026-07-22/lg-095-demo-verify.md` | served | canonical gained a ` ```text ` language hint |
| `2026-10/cyclonedx-data-loss-proof-202610.md` | served | canonical gained a ` ```text ` language hint |
| `2026-10/paper-story.md` | served | canonical gained a ` ```text ` language hint |
| `DRIFT-20261029.md` | served | canonical gained a ` ```text ` language hint |
| `tsa_stamp.sh` | denied | canonical script evolved after publication; nginx returns 403 |
| `tsa_stamp_lg_v24.sh` | denied | canonical script evolved after publication; nginx returns 403 |

Every row is pinned in `docs/MIRROR-PINS.json` with **both** sha256 values:
the canonical bytes and the published bytes. The gate recomputes both on every
run; it does not trust the values in the file. A copied pin, a changed byte, or
a swapped side is a `DRIFT`.

## 3. What 3A does and does not do

3A does **not** eliminate the seven differences. It turns an implicit,
code-embedded exception list into an explicit ledger, and it prevents a new
divergence from landing. "Fixed the mirror" would be the wrong description;
"registered the historical exceptions and gated the future" is the right one.

The seven are not rewritten because those published bytes may be anchored by a
TSA token. Rewriting them to match a later editorial fix would change bytes that
were already timestamped. If they ever need to be made identical, that is a
separate decision with its own re-timestamping cost, not a side effect of this
gate.

## 4. Running the gate

```sh
node scripts/sync-www-tsa.cjs --check
```

Exit codes: `0` clean, `1` `MISSING` / `DRIFT` / `STALE-PIN`, `2` usage or
config error. Failures name the path, for example:

```text
DRIFT docs/tsa/2026-10/paper-story.md (published changed: ...; pin says ...)
MISSING docs/tsa/2026-10/new-artifact.md (expected www/docs/tsa/2026-10/new-artifact.md)
```

`--write` only copies files that are missing from `www/docs/tsa/`. It never
overwrites an existing file, never deletes a `www`-only token, and has no
`--force`. If an existing file diverges, a human must decide whether the source
is wrong (fix it) or the divergence is historical (add a pin with a reason).

## 5. CI

`.github/workflows/mirror-check.yml` runs the negative tests and the gate only
when one of these paths changes: `docs/tsa/**`, `www/docs/tsa/**`,
`docs/MIRROR-PINS.json`, the gate, the test, or the workflow itself. The full
check is cheap (276 hashes, under two seconds), but there is no reason to run it
on an unrelated pull request.

`scripts/test-mirror-gate.cjs` proves the gate can fail before it is trusted:
a changed byte, a missing file, and a pin whose published sha256 is all zeros
must each exit 1 and name the path. Happy-path-only tests do not count.

## 6. Check-live uses the same ledger

`scripts/check-live.cjs` no longer embeds the five served pins. It reads
`docs/MIRROR-PINS.json` and compares the live bytes against `publishedSha256`
for `delivery: served` entries. `delivery: denied` entries are skipped because
nginx answers 403 before a byte comparison is possible. The expected output on
2026-12-07 is unchanged:

```text
269/276 identical, 2 denied by policy, 5 known mirror diff (pinned)
```

## 7. Invariants

1. Never rewrite a byte that a `.tsr` anchors.
2. Never delete a `www`-only token to make the trees look equal.
3. A new `docs/tsa/` file without a mirror copy fails the gate.
4. A new `www`-only token does not fail the gate; that is the superset rule.
5. A pin must match both sides; changing either side is `DRIFT`.
6. The ledger is append-only in spirit: removing a pin requires a separate
   change that explains why the bytes are now identical.

## 8. Published copies outside `docs/tsa/`

`docs/tsa/` is not the only place where a canonical file has a published twin.
`docs/TSR-MANIFEST-20261029.md` is the one `scripts/check-live.cjs` uses as the
expectation for the page nginx serves, and until 2026-12-19 its published copy
under `www/docs/` had never been updated after it was first written. The check
compared live bytes against the canonical file, so it could not pass - and
nothing in the deploy path ran it, which is why the red state went unnoticed for
five days (issue #1000).

The rule now has a second gate: `docs/PUBLISHED-COPIES.json` lists pairs, and
`scripts/check-published-copies.cjs` asserts both files exist and are
byte-identical. It is an explicit list rather than a glob over the two roots,
because `docs/` and `www/docs/` are a published subset/superset by design - 298
names in common, 269 identical, 29 different - so a glob would report two dozen
legitimate differences as failures.

```sh
node scripts/check-published-copies.cjs
```

Exit codes: `0` identical, `1` `DRIFT` or `MISSING`, `2` usage or malformed
list. The list is validated before anything is counted: an entry that escapes
the tree, repeats a path, or omits a reason fails with `SHAPE CHECK: FAILED`
and prints no verdict, and an empty list is rejected because it asserts nothing.
`scripts/test-published-copies.cjs` exercises all four failure shapes plus the
happy path, including that a deleted copy reports `MISSING` and not `DRIFT`.
