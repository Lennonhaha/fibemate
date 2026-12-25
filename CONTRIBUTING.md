# Contributing to FIBEMATE

Thanks for your interest in contributing! FIBEMATE is a post-quantum cryptography full-stack engineering verification platform, licensed under GPLv3.

## Code of Conduct

- Be respectful and constructive.
- Assume good faith.
- Focus on the technical merit of ideas, not the person.

## AI-Assisted Contributions

AI-generated code (including from Copilot, ChatGPT, or similar tools) is welcome, but **must meet the same standards as human-written code**:

- The human contributor is fully responsible for the change
- AI-assisted PRs require the same review process
- AI does not count as an independent contributor for Bus Factor purposes
- Security-sensitive changes must include human analysis beyond AI output

See [OpenSSF Roadmap](docs/openssf-roadmap.md) for our policy on AI contributions.

## How to Contribute

### Reporting Bugs

Open an [Issue](https://github.com/Lennonhaha/fibemate/issues) with:

1. **Title**: Short, descriptive summary
2. **Environment**: OS, Node.js version, browser (if applicable)
3. **Steps to reproduce**: Minimal, self-contained example
4. **Expected vs actual behavior**
5. **Relevant logs or error messages**

### Suggesting Features

Use [Discussions → Ideas](https://github.com/Lennonhaha/fibemate/discussions/categories/ideas) before opening a PR. Describe:

- The problem you want to solve
- Your proposed approach
- How it fits into FIBEMATE's scope (PQC primitives, hybrid KEM, FPGA, Chinese crypto, research modules)

### Issue Labels

We use a small, curated label set to triage issues and PRs. Pick the most
specific label — not every possible one.

| Label | Meaning | When to use |
|-------|---------|-------------|
| `good first issue` | Low barrier, well-scoped task | Your first contribution; docs, tests, small fixes |
| `good second issue` | Moderate follow-up | A step up: needs familiarity with one module |
| `help wanted` | Needs a contributor | Any issue the maintainer can't take on alone |
| `bug` | Something is broken | Confirmed defect with reproduction |
| `enhancement` | New capability | Feature request that fits project scope |
| `documentation` | Docs-only | Typos, missing examples, translations |
| `perf` | Performance | Benchmarks, SIMD/NTT optimization, latency work |
| `security` | Security-sensitive | Side-channels, KAT, timing, key handling |
| `crypto` | Primitive internals | ML-KEM/ML-DSA/SM2/SM3/SM4 core code |
| `ci` | Build/tooling | Workflows, scripts, checks |
| `dependencies` | Dependency bumps | Dependabot / manual version updates |

**Performance changes** (`perf`) must include before/after benchmark numbers — see
`scripts/bench-pqc.js` for the canonical baseline (`node scripts/bench-pqc.js --full`).

**Security-sensitive changes** (`security`) follow the mandatory 24-hour cool-down
and require a security reasoning section in the PR (see [Code Review](#code-review)).

### Pull Requests

1. **Fork** the repository
2. Create a **feature branch** following naming conventions:
   - `feature/description` — new features
   - `fix/description` — bug fixes
   - `docs/description` — documentation
   - `security/description` — security fixes
   - `perf/description` — performance improvements
3. **Keep changes focused**: One PR = one logical change
4. **Test your changes**:

   ```bash
   npm test                          # Unit tests
   node ci-smoke.mjs --json 2>&1    # Integration smoke tests
   ```

5. **Verify no regressions** in existing KAT vectors
6. **Sign your commits** (DCO required):

   ```bash
   git commit -s -m "feat: description"
   ```

7. Submit the PR against `main` (not `master`)

### Pre-submit self-checks (recommended)

Two failures keep showing up in documentation PRs, and both take seconds to catch locally.

**1. Encoding damage.** PowerShell redirection and editor saves have both produced GBK mojibake and U+FFFD replacement characters in this repository.

```bash
node scripts/check-encoding.cjs                  # all tracked text files
node scripts/check-encoding.cjs docs/x.md        # or just what you touched
```

**2. A forbidden phrase written inside the rule that forbids it.** If a rule says "do not publish X", the sentence explaining the rule must not contain X either, or the grep that proves compliance still hits the rule document.

```bash
git grep -n -E "<pattern>" -- README.md docs www tools
```

To automate both, enable the optional hook (not required, not enforced for contributors):

```bash
git config core.hooksPath scripts/hooks
```

It runs the encoding check on staged text files and the patterns listed in `scripts/hooks/forbidden-literals.txt`. Skip it for a single commit with `git commit --no-verify`.

### Commit Style

- Write in English
- Use imperative mood: "Fix NTT pipeline stall" not "Fixed NTT pipeline stall"
- First line ≤ 72 characters, then blank line, then details

### What We Accept

| Area | Welcome? | Notes |
|------|----------|-------|
| ML-KEM-768 / SLH-DSA | ✅ | Must match FIPS 203/205 KAT vectors |
| SM2 / SM3 / SM4 | ✅ | Must match GB/T test vectors |
| TLS 1.3 Hybrid KEM | ✅ | Path A (oqs-provider) or Path C (application-layer) |
| FPGA NTT (Artix-7) | ✅ | Vivado 2023.1+, WNS ≥ 0 |
| LookingGlass / VWZ | ⚠️ | Research-only; requires security discussion first |
| Documentation | ✅ | Fixes, translations, examples |
| Benchmarks | ✅ | Reproducible methodology |

### What We Don't Accept

- Breaking changes to public APIs without prior discussion
- Undocumented "security improvements" to cryptographic code
- Large binary files (use `git-lfs` or external hosting)
- Anything that weakens post-quantum security guarantees

## Frontend (www/) Discipline

All tool pages under `www/tools/` must follow these four rules:

1. **Zero external dependencies.** No CDN, no framework, no webfont
   links. Pure native HTML/CSS/JS with Canvas 2D or inline SVG only.
2. **No living-artist attribution.** Hero visuals may reference the
   styles of deceased artists (Van Gogh / Turner / Klimt / Kandinsky /
   Matisse / Zhao Mengfu), or use plain style descriptors
   ("starry swirl", "gold-leaf mosaic", "geometric composition").
   Do not name living artists. Avoid trademark, likeness, and
   copyright risk.
3. **Accessibility (WCAG).** Interactive elements must carry
   `tabindex`, `role`, and `aria-label`; must be keyboard reachable;
   must honor `prefers-reduced-motion`.
4. **Directory naming.** Use kebab-case for tool directories
   (`blind-spot-map`, `time-ledger`, `time-machine`).

## Development Setup

See [BUILD.md](BUILD.md) for full instructions. Quick start:

```bash
git clone https://github.com/Lennonhaha/fibemate.git
cd fibemate
npm install
node ci-smoke.mjs   # verify baseline
```

## Production Deployment

FIBEMATE runs on a single Aliyun ECS instance. The production layout is:

| Path | Role |
|------|------|
| `/opt/fibemate-repo` | Git repository (nginx static root = `/opt/fibemate-repo/www`) |
| `/opt/fibemate-full` | PM2 runtime directory (`src/index.js`, `node_modules/`, `data/`) |

### Single source of truth

The git repository is the **only source of truth**. The PM2 runtime directory
must never be edited directly — changes go through git first, then sync to
production.

### Deploy workflow

```bash
# 1. On the server, unlock the protected trees: directories AND the files inside them
#    (production sets +i on both layers; unlocking only the directories leaves every file
#     immutable, and git then fails with "unable to unlink ...: Operation not permitted")
for d in /opt/fibemate-repo/www /opt/fibemate-repo/packages /opt/fibemate-repo/docs; do
  sudo find "$d" -type d -exec chattr -i {} \; 2>/dev/null || true
  sudo find "$d" -type f -exec chattr -i {} \; 2>/dev/null || true
done

# 2. Pull latest main
cd /opt/fibemate-repo
git pull --ff-only origin main

# 3. Re-lock (directories and files)
for d in /opt/fibemate-repo/www /opt/fibemate-repo/packages /opt/fibemate-repo/docs; do
  sudo find "$d" -type d -exec chattr +i {} \; 2>/dev/null || true
  sudo find "$d" -type f -exec chattr +i {} \; 2>/dev/null || true
done

# 4. Sync backend to runtime directory (if backend/src/ changed)
cp -r /opt/fibemate-repo/src/* /opt/fibemate-full/src/
cp -r /opt/fibemate-repo/backend/src/* /opt/fibemate-full/src/  # if exists

# 5. Restart PM2
pm2 restart fibemate

# 6. Verify
curl -sI https://fibemate.net/ | head -1
curl -sI https://fibemate.net/api/auth/verify | head -1  # expect 401 (no token)
```

### What NOT to do

- **Do not** edit `/opt/fibemate-full/src/index.js` directly on the server.
  Make the change in git, merge via PR, then deploy.
- **Do not** `scp` files to the server without a corresponding git commit.
- **Do not** leave `chattr -i` unlocked after deployment.

### chattr locked paths

The following trees are immutable (`chattr +i`) on production. Both the directories
**and the files inside them** carry the flag, so every deploy unlocks and re-locks two
layers:

- `/opt/fibemate-repo/www` (nginx static root)
- `/opt/fibemate-repo/packages` (npm packages)
- `/opt/fibemate-repo/docs` (documentation)

Always unlock before `git pull`, re-lock after. Unlocking the directories alone is not
enough: git rewrites a file by unlinking the old inode, which fails with
`unable to unlink ...: Operation not permitted` while that file is still immutable
(seen in the production deploy on 2026-10-17). Full procedure and copy-paste commands:
[`docs/deployment.md`](docs/deployment.md) section 6. When counting what is still
locked, note that `lsattr -R` also prints blank lines and directory headers, so both
have to be filtered out before counting.

The [`server-sync.sh`](https://github.com/Lennonhaha/fibemate-tools/blob/main/scripts/server-sync.sh)
script in fibemate-tools automates this with a `trap` safety net.

## Cryptographic Code Policy

- All cryptographic changes **must** pass existing KAT (Known Answer Test) vectors
- New cryptographic code **must** include KAT vectors referencing a published standard or test source
- Security-sensitive changes require a detailed explanation in the PR description
- **Never** commit private keys, test credentials, or `.env` files

## Developer Certificate of Origin (DCO)

By contributing to this project, you certify the terms of the [Developer Certificate of Origin](./.github/DCO) (v1.1):

- (a) The contribution was created in whole or in part by you and you have the right to submit it under the open source license indicated in the file; or
- (b) The contribution is based upon previous work that, to the best of your knowledge, is covered under an appropriate open source license and you have the right under that license to submit that work with modifications; or
- (c) The contribution was provided directly to you by some other person who certified (a), (b) or (c) and you have not modified it.

**All commits must be signed (`git commit -s`)** with a `Signed-off-by` trailer whose email matches the commit author (`%ae`) or committer (`%ce`). PRs that are missing a sign-off, or whose sign-off email matches neither, are rejected by the [`dco.yml`](./.github/workflows/dco.yml) CI check. Set your identity so the trailer and author agree:

```bash
git config user.email research@fibemate.net
```

On a GitHub squash merge the committer is `noreply@github.com`; a sign-off that matches the author is accepted. Run the gate locally with `bash scripts/dco-check.sh --self-test`.

## License

By contributing, you agree that your contributions will be licensed under the [GPLv3](LICENSE). FIBEMATE's GPLv3 license is non-negotiable — it ensures post-quantum cryptography remains auditable and free for everyone.

## Questions?

- [Discussions → Q&A](https://github.com/Lennonhaha/fibemate/discussions/categories/q-a)
- [Discussions → General](https://github.com/Lennonhaha/fibemate/discussions)

## Code Review

### Why Review Matters

FIBEMATE handles cryptographic code. Even a one-line change to an NTT routine or a
masking strategy can affect security guarantees. Every change — regardless of author —
must be reviewed.

### Review Process

1. **Self-review** (required): The author must review their own diff before requesting
   external review. Run this checklist manually:
   - I have explained *why* this change is needed in the PR description.
   - I have run the relevant test suite (unit + KAT + smoke).
   - I have verified no KAT vector regressions.
   - If cryptographic code: I have explained the security reasoning.
   - If performance code: I have included benchmark numbers (before/after).

2. **Automated review** (required): CI runs a standardised review pipeline on every PR:
   - ESLint / cargo clippy (code quality)
   - KAT regression check (correctness)
   - Security keyword scanner (catches unsafe patterns like `Math.random`, non-constant-time loops)
   - ShellCheck for shell scripts
   - `npm audit` / `cargo audit` for dependency vulnerabilities

3. **Human review** (where available): At least one external reviewer must approve
   before merge. For cryptographic changes, the reviewer should verify:
   - Algorithm logic against the published standard (FIPS 203, GB/T 32918, etc.)
   - No new side-channel vectors introduced.
   - Test vectors match reference implementations.

### Single-Maintainer Adaptation

FIBEMATE is currently maintained by one person. This is a recognised limitation for
OpenSSF "Silver" badge eligibility. Until external contributors join:

- **Automated review output serves as the de facto second-reviewer record.**
  Every merged PR must have a passing CI review run visible in the PR timeline.
- **Security-sensitive changes undergo a mandatory 24-hour cool-down**: the author
  must re-review their own change after at least 24 hours before merging.
- **Design reviews for cryptographic changes are archived** in
  [Discussions → Design Review](https://github.com/Lennonhaha/fibemate/discussions/categories/design-review)
  or captured in commit messages with reasoning.

### Merge Criteria

A PR may be merged when:

| Criterion | Required? | Verified by |
|-----------|-----------|-------------|
| All CI checks pass (lint, test, KAT, audit) | Required | GitHub Actions |
| At least one approving review | Required | GitHub PR review |
| No unresolved review comments | Required | GitHub PR timeline |
| Breaking change: prior discussion in Discussions | Required | Link in PR |
| Cryptographic change: security reasoning documented | Required | PR description |
| Documentation updated (API, architecture, README) | If applicable | PR diff |
| Benchmarks not degraded | If performance change | Benchmark comment |

### Review Records

All review decisions are permanently archived in:

1. **GitHub PR timeline** — automated review results + human review comments.
2. **Commit messages** — `Reviewed-by:` trailer where applicable.
3. **TSR timestamp chain** — major security milestone commits are timestamped
   (see `www/docs/tsa/` — TSR manifests link SHA256 of reviewed code versions).

For audit purposes, every merged cryptographic change must be traceable:
`PR` → `CI review run` → `commit SHA` → `TSR timestamp`.

### Exceptions

- **Release tagging** (version bumps, changelog): self-merge allowed after CI passes.
- **Documentation-only fixes** (typos, formatting): one approving review or 24h cool-down.
- **Emergency security fixes**: documented in SECURITY.md, retroactive review required.

## Looking for Contributors

FIBEMATE is built and maintained by a single person today. We want to grow it
into a community-owned PQC engineering resource. There are two ways to get involved.

### Contributor (no write access required)

You are a contributor if you can:

- Run the project by following the README Quick Start
- Read and modify the code
- Submit a PR that passes CI

**Start here:** pick a
[`good-first-issue`](https://github.com/Lennonhaha/fibemate/issues?q=is%3Aissue+is%3Aopen+label%3Agood-first-issue),
or propose a change in
[Discussions → Ideas](https://github.com/Lennonhaha/fibemate/discussions/categories/ideas).

No cryptography background is required — documentation, tests, and examples all count.

### Collaborator (write access, merges PRs)

Collaborators hold `write` access and help maintain the project. We invite
contributors who have:

| Condition | Requirement |
|-----------|-------------|
| Track record | Submitted **2–3 quality PRs** (passing CI, following code style, constructive review discussion) |
| Sustained involvement | Continues participating — not a one-PR-and-gone contributor |
| Trust | Established through contribution history, not by asking |

Collaborators are invited individually after we have worked together — we do
not grant write access to strangers.

### How we evaluate (the invisible filter)

| Dimension | What we look for |
|-----------|------------------|
| Code quality | PRs pass CI and follow the style in this file |
| Communication | Issues/PRs are constructive and respect project direction |
| Focus | Deep work in one area beats scattered drive-by changes |
| Consistency | Sustained participation, not a single dropped PR |

### How to join

1. Pick an issue or propose a change.
2. Submit a PR (CI runs all tests automatically).
3. We review and provide feedback.

We welcome everyone regardless of experience level. If you're stuck, ask in
[Discussions → Q&A](https://github.com/Lennonhaha/fibemate/discussions/categories/q-a).

> Active contributors who submit 2–3 quality PRs may be invited as Collaborators
> with write access.

## What a reviewable PR looks like

Every PR description has three headings. The `pr-body-gate` check fails without them:

- **Action** — what changed, in one paragraph, no marketing.
- **Evidence** — the command, CI run, or file that proves it. `N/A` is allowed only for pure prose.
- **Delta** — what is different for a user, an operator, or an attacker. "Nothing" is a valid answer.

Small PRs are easier to review than large ones. If a change touches cryptography, the KEM/KAT gates
must be green and the PR must say which test would fail if the change were wrong.

## Reviewing (and how to become a reviewer)

We have zero third-party approvals today and we are not going to manufacture them. If you want to
review, pick any open PR, read the Evidence section, and leave one concrete comment — a wrong
comment, an untested edge case, or a missing negative test are all useful. Sustained, specific
review earns commit access; drive-by approvals do not.

Response expectation: best effort within 5 working days. Security reports go through
[SECURITY.md](SECURITY.md), not the issue tracker.
