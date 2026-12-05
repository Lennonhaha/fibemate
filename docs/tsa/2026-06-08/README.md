# Tokens in this directory

`timestamp-manifest.json` lists the artifacts stamped on this day: thirteen files, each with the
size and SHA-256 that its token was issued over.

One token here is not in that manifest: `ml-kem-768-td.js.tsq` / `.tsr` (942 B token). It anchors
`src/crypto/ml-kem-768-td.js`, a module that was retired and deleted later. The retirement is
recorded in `../2026-10-28-retire-ml-kem-768-td/` and is itself time-stamped (lg-109 and lg-110),
so the earlier token and the retirement record answer different questions:

- this token answers "did this exact file exist then";
- the retirement record answers "is this file still part of the tree, and why not".

The retirement record states that this token is frozen: it must not be regenerated, moved or
deleted. It is historical evidence, not a current claim, and it is not an orphan to be cleaned up.

Verification rule for both cases: verify a token against its own `.tsq`, then compare the imprint
with the size and hash in the manifest of its day. Verifying a historical token against the
current working tree is expected to fail; that is age, not tampering. Several of the thirteen
entries in `timestamp-manifest.json` no longer match the current file bytes for the same reason.

The tree-wide index of tokens is `docs/TSR-MANIFEST.md`.
