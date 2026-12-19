<!-- SPDX-License-Identifier: GPL-3.0-only -->

# How to produce a reproducible CBOM observation of a public repository

*Generic methodology. It names no third-party project and quotes no observation. Do not add counts, repository names, or commit SHAs from any specific observation to this file.*

## What this is

An **observation** answers one narrow question: *which cryptographic algorithm names appear, as literals, in a given subset of a given commit of a public repository?*

It is reproducible: anyone with the same commit, the same tool version and the same scope should get the same counts.

## What this is not

It is **not** a security assessment, an audit, a vulnerability report, a migration recommendation, or a statement about a deployed service. A CBOM records inventory. It has no model of correctness, parameter adequacy, key management, protocol composition, or side channels. Reading "AES-GCM 5" as "secure" and "RSA 2" as "insecure" are both errors of the same kind: mistaking a name count for a judgement.

## Procedure

1. **Pin the subject.** Record `owner/repo`, the full 40-character commit SHA, the commit date, and the repository's license. Never describe a moving branch.
2. **Pin the tool.** Record the tool name, exact version, and the commit it was built from.
3. **Declare the scope.** If you fetched a subset, say which directories were included and which were excluded. A sparse or shallow fetch is fine as long as the boundary is stated. **If test directories are included, say so explicitly — an algorithm name found in a test file is not a production asset.** The same applies to documentation and manifests: a `SHA256SUMS` file is a list of hashes, not an implementation, and it will inflate counts if the scanner cannot tell the difference.
4. **Run once, publish the command.**

   ```bash
   cbom-scan --dir <checkout> --out <file>.json --spec 1.7
   ```

5. **Report aggregates first.** Algorithm name, occurrence count, and the scope they came from. Detail is opt-in, not default.
6. **State the limits in the same document**, not in a footnote: literal-token matching misses algorithms reached through a wrapper under a different name; per-component occurrence caps exist (so any ratio of test-to-production hits is a floor, not a measurement); excluded directories are unexamined, not empty; test code and manifest hash lists are not distinguished from source unless the tool marks them.

## Publishing rules

- **No conclusions.** Do not write that the subject is secure, insecure, compliant, non-compliant, migrated, or at risk. Do not write that it "needs" anything.
- **No code excerpts.** Publish counts and paths only if the license and the subject's own policy clearly allow it; default to counts. A CBOM is a summary, not a redistribution.
- **No defect handling in public.** If the exercise surfaces something that looks like a defect rather than an inventory gap, it goes to the project's own disclosure channel and nowhere else. An inventory observation is not a disclosure vehicle.
- **No implied endorsement.** Do not use a third party's name to suggest a relationship, evaluation, or approval that does not exist.

## Why bother

Two honest reasons, both modest:

- **Real code finds real gaps.** Synthetic fixtures only exercise the cases you already thought of. Scanning a large real codebase tends to reveal *false absences* — primitives that are plainly present in source but absent from the tool's catalogue — which are invisible when every test is written against the same catalogue.
- **A reusable shape.** The same six steps apply to any public repository, so the output is comparable across subjects instead of being a one-off document.

## Boundary statement to keep in the file

> This document is an observation of a public repository at a pinned commit, produced with a named tool version. It contains no assessment of security, correctness, or fitness for purpose, and implies no relationship with the project's maintainers.
