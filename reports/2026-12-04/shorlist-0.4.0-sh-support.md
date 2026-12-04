# ShorList 0.4.0: shell-script support in cbom-tools 0.3.4

Date: 2026-12-05
Repo: `fibemate-tools`, path `cbom-tools/`
Branch: `feat/cbom-sh-support`, cut from `origin/main` = `088ccb1`
Version: `0.3.3` -> `0.3.4`

## What changed

A shell script names its algorithm in a command argument. The two readers that
already existed cannot see that shape:

- the bare-name rules expect a boundary before the name, and the name is glued
  to a leading `-` (`-aes-256-cbc`);
- the call-site readers expect `(` (`createCipheriv('aes-256-cbc')`).

So `.sh` files were not scanned at all, and adding the extension alone would
have produced almost no evidence. This change adds a third reader and the two
map entries:

| Anchor | Change |
|---|---|
| `cbom-scan.cjs:244` `SCAN_EXT` | `sh`, `bash` added |
| `cbom-scan.cjs:347` `LANGUAGES_BY_EXT` | `.sh` and `.bash` -> `shell` |
| `cbom-scan.cjs` `collectShellCommands` | new reader for `openssl enc`, `openssl dgst`, `gpg --cipher-algo/--digest-algo` |
| `cbom-scan.cjs` `scanSource` | calls the reader for `.sh`/`.bash`, after the registry pass |

`DATA_EXT` (`cbom-scan.cjs:377`) is deliberately unchanged: a shell script is
code, so it answers "which language implements this" and must not be treated
as data.

## Positive matrix (each is a test)

| Input | Component | Language |
|---|---|---|
| `openssl enc -aes-256-cbc -pbkdf2` | AES-CBC | shell |
| `openssl dgst -sha256 -sign key.pem` | SHA-256 | shell |
| `gpg --cipher-algo AES256 --symmetric` | AES | shell |
| `.bash`: `openssl enc -aes-128-gcm` | AES-GCM | shell |
| `ssh-keygen -t rsa` (bare-name rule, for contrast) | RSA | shell |

## Negative matrix, by category

| Category | Input | Result |
|---|---|---|
| comment | `# openssl enc -aes-256-cbc ...` | silent |
| log line, quoted | `echo "openssl enc -aes-256-cbc"` | silent |
| log line, unquoted | `echo openssl enc -aes-256-cbc` | silent |
| listing command | `openssl list -cipher-algorithms` | silent |
| variable | `openssl enc -$CIPHER` | silent |
| version probe | `openssl version -a` | silent |

The unquoted log line needed its own guard: the shared `LOG_CALL` rule expects
call punctuation (`echo(`), which a shell does not use. The guard is local to
the shell reader rather than a widening of `LOG_CALL`, so no other language's
suppression behaviour moved.

## Verification

```
$ node --test
# tests 282
# pass 281
# fail 0
# skipped 1

$ node --test test/shell-cli.test.cjs
# tests 10
# pass 10
# fail 0

$ node --check cbom-scan.cjs      # exit 0
$ node cli.cjs --version
cbom-tools 0.3.4
```

No BOM and no U+FFFD in any modified file (`cbom-scan.cjs`, `package.json`,
`package-lock.json`, `CHANGELOG.md`, `README.md`, `test/shell-cli.test.cjs`).

## A defect found while wiring it up, and how it was caught

The first version returned zero hits even though `collectShellCommands()`
returned the right sites. `m.index` from
`/(?:^|[\s;&|()`])(openssl|gpg)\s+/` points at the *boundary* character, not
at the command: the match began at the newline that ends the shebang, so
`isNotAUse()` judged the line `#!/bin/sh` (a comment) and suppressed every
site. The probe that caught it compared two observations: the collector said
1 site, `scanSource()` said 0 algorithms. The fix offsets the index by the
command's position inside the match.

This is the "same command, two answers" shape: neither number is wrong on its
own, the pair is what shows the bug.

## Known limits, stated not papered over

- `openssl enc -$CIPHER`, `gpg --cipher-algo "$ALGO"`: not recovered. Static
  text cannot know the value.
- A command inside a heredoc body is read as if it were live code. The shell
  reader has no heredoc parser; a report that scans install docs may see an
  example as a use. This is a recall/false-positive trade-off, not a silent
  one: the line is reported with its file and line.
- Only the three command families above are read. `openssl req -newkey
  rsa:2048`, `openssl genpkey -algorithm RSA` and `ssh-keygen -t rsa` reach the
  bare-name rules (RSA) but not a parameter-level component.
- `sh -c '...'` is read, because the text is in the file. A command assembled
  at run time from multiple variables is not.

## Why this matters for ShorList 0.4.0

ShorList's dependency axis counts a row only when a declaration or a call site
is visible. Shell wrappers around `openssl` and `gpg` are common in deployment
scripts and were previously invisible: the file was skipped, and even a scan
would have seen `-aes-256-cbc` as prose. The new reader turns that class into
evidence with a language tag (`shell`), which is the same contract the other
languages already follow.
