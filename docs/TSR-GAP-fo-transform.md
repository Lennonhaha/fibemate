# TSR anchor gap: `fo-transform.test`

**Recorded:** 2026-12-14  
**Status:** missing source, historical timestamp only

## What is present

- Timestamp file: `backend/timestamps/pqc_20260607/fo-transform.test.tsr`
- TSR SHA-256: `e51a4a7d206627adf975f256c17c36f1ffe4331712d637b3f86f7adac793804f`
- The TSR is still a valid historical timestamp. It should not be deleted or
  rewritten.

## What is missing

The timestamp manifest names the source file:

```text
backend/test/pqc/fo-transform.test.js
SHA-256: 2c1f7a98606a7408bbb36a1e3620d743b99aafffa283ccc226f639372bf41f3f
```

That source file is not present in the current tree.

## History check

`git log --all --name-status --oneline -- '*fo-transform*'` shows only additions
of the `.tsr` itself:

```text
A  backend/timestamps/pqc_20260607/fo-transform.test.tsr
```

`git log --all --oneline -- backend/test/pqc/fo-transform.test.js` returns no
commits. Therefore the source test was never tracked in this repository's
history; there is no commit from which to restore it.

## Correct reading

- The TSR proves that *some* file with the recorded digest existed at timestamp
  time. It does not prove that the current tree contains that file.
- Do not cite `fo-transform.test` as current-tree test coverage.
- The replacement coverage for FO coordinate behaviour is
  `packages/pqc-kem/test/fo-coordinate-mutation.test.js`; it is a current-tree
  test, separate from the historical TSR anchor.
- If the original operator artifact is recovered, verify its SHA-256 against
  the value above before treating it as the anchored file.

## Why the old manifest was not edited

`docs/TSR-MANIFEST.md` (2026-09-04 snapshot) is intentionally byte-identical
because its digest is inside a sealed timestamp package. The gap is recorded in
the current manifest (`docs/TSR-MANIFEST-20261029.md`) and in this note instead.
