# Community backing: ShorList / cbom-tools adapter

Status: verified against the GitHub API on 2026-12-06. Every SHA below was read from
`GET /repos/shorlist/shorlist/commits?per_page=100`, not from memory or a screenshot.

## What happened

`shorlist/shorlist` is a scoring harness for post-quantum readiness. We contributed a
`cbom-tools` adapter so that CBOM documents produced by `cbom-tools` can be scored by it.
Three pull requests, all merged by the maintainer:

| PR | Merged | Title | Size |
|---|---|---|---|
| [#4](https://github.com/shorlist/shorlist/pull/4) | 2026-11-30 | adapters: add cbom-tools (CycloneDX 1.7), and read text as UTF-8 | 250/−33, 16 file(s) |
| [#5](https://github.com/shorlist/shorlist/pull/5) | 2026-12-06 | adapter(cbom-tools): prefer the component name when it is more specific | 10/−1, 1 file(s) |
| [#7](https://github.com/shorlist/shorlist/pull/7) | 2026-12-04 | tests: read declared fixtures and results as UTF-8 | 6/−6, 1 file(s) |

Commit mix on `main` at capture time: **60 commits total**, of which
`Lennonhaha` 3, `StanimirTenev` 56, `Johnbjoseph-cybersec` 1.

## Full commit list

| Date | SHA | Author | Subject |
|---|---|---|---|
| 2026-12-06 | `3addf11` | Lennonhaha | adapter(cbom-tools): prefer the component name when it is more specific (#5) |
| 2026-12-04 | `e14fde1` | Lennonhaha | tests: read declared fixtures and results as UTF-8 (#7) |
| 2026-12-01 | `1092bd8` | StanimirTenev | Test: pin the weak-axis rule by which a registry row picks its family |
| 2026-12-01 | `53722a1` | StanimirTenev | ShorList 0.4.0: results on 2121 rows, README |
| 2026-12-01 | `27cf4ec` | StanimirTenev | README and CONTRIBUTING: say how rows were checked, without claiming every row was |
| 2026-12-01 | `ba88a30` | StanimirTenev | Version 0.4.0: catalogue (VERSION), generator (`__version__`) and CITATION.cff |
| 2026-12-01 | `fe800f1` | StanimirTenev | README and CONTRIBUTING: review as practised, and what the catalogue does not hold |
| 2026-12-01 | `d986ac6` | StanimirTenev | Rows: dependency declarations of single-family libraries in pip, npm and Cargo manifests |
| 2026-12-01 | `3c8e01d` | StanimirTenev | Decoys: a PQC-washing class, eight rows in four ecosystems |
| 2026-12-01 | `9473e44` | StanimirTenev | Registered names read by rule: four IANA registries decomposed, with source and date |
| 2026-12-01 | `6dc74d0` | StanimirTenev | Network axis: SL-2064 is a TLS 1.2-only item; README says how many rows the axis sees |
| 2026-12-01 | `34a11b0` | StanimirTenev | Declaration axis: a quantum/classical parameter mismatch takes its direction from the declaration |
| 2026-11-30 | `4b62731` | Lennonhaha | adapters: add cbom-tools (CycloneDX 1.7), and read text as UTF-8 (#4) |
| 2026-11-15 | `f5ca75c` | StanimirTenev | ShorList 0.3.1: qci-pqc 2.3.4.5 measured; README on axes, strict parent_only, hybrids |
| 2026-11-15 | `090cf6c` | StanimirTenev | README (Why): name QCI's CBOM-Benchmark; narrow "no open list" to the unit ShorList adds |
| 2026-11-10 | `65377e2` | StanimirTenev | Semgrep and cdxgen on 0.3.0: measured on GitHub's runners, README table |
| 2026-11-10 | `e2395d0` | StanimirTenev | ShorList 0.3.0: version, results on 2099 rows, README |
| 2026-11-10 | `05965fd` | StanimirTenev | Add 53 rows: databases, backups, OPC UA, code signing, service mesh, workload identity, network gear |
| 2026-11-10 | `ac93e2a` | StanimirTenev | Preference offers: a key outside the offer is not a negotiated group; reference result regenerated |
| 2026-11-10 | `0cb3d76` | StanimirTenev | Declaration axis: exposure label per pair and two preference offers per listener |
| 2026-11-10 | `2be273e` | StanimirTenev | README: 78 candidates wait in candidates/, not 75 |
| 2026-11-10 | `aee12cb` | StanimirTenev | Merge pull request #2 from Johnbjoseph-cybersec/jbj/pem-and-pqc-key-files |
| 2026-11-10 | `bd9dae2` | Johnbjoseph-cybersec | PEM rows SL-3637-3647: PKCS #8, SPKI and X.509 labels; ML-KEM-768 and ML-DSA-65 key files |
| 2026-11-09 | `afc3ccf` | StanimirTenev | README: cyclonedx-cli drops 1.7 crypto fields (#455), fix proposed (#456) |
| 2026-11-07 | `f38ea88` | StanimirTenev | README: stack filter and CI action are planned for v0.3, not before v0.2.0 |
| 2026-11-07 | `7496eb3` | StanimirTenev | SECURITY.md names the PEM rows; README: the placeholder body was in drafts of v0.2.0 |
| 2026-11-07 | `a52299a` | StanimirTenev | Issue forms carry their labels; SECURITY.md (private reporting, test keys are throwaway) |
| 2026-11-07 | `fc2fe4a` | StanimirTenev | 0.2.0: date-released 2026-11-07 |
| 2026-11-07 | `3398990` | StanimirTenev | v0.2.0 results: all scanners measured on catalogue 5d0e1800; README Results rewritten with and without registry rows |
| 2026-11-07 | `551ebdf` | StanimirTenev | Workflow: run on push to run-semgrep / run-cdxgen |
| 2026-11-07 | `1b33707` | StanimirTenev | Workflow: measure one scanner in shards on GitHub (semgrep, cdxgen) |
| 2026-11-07 | `e026a85` | StanimirTenev | Merge branch 'v0.2-deklaracia' into v0.2 |
| 2026-11-07 | `96f7362` | StanimirTenev | Merge branch 'v0.2-mreja' into v0.2 |
| 2026-11-07 | `fbf3a11` | StanimirTenev | Declaration-vs-observation axis (TLS): 60 rows, sbom-tools and cyclonedx-cli adapters, reference comparator |
| 2026-11-07 | `21c51b8` | StanimirTenev | Merge branch 'v0.2-ai' into v0.2 |
| 2026-11-07 | `f96b747` | StanimirTenev | Network axis: live servers, wire.yaml, ssh-audit/testssl.sh/sslyze/nmap/Zeek adapters |
| 2026-11-07 | `c9476d9` | StanimirTenev | Merge branch 'v0.2-popravki' into v0.2 |
| 2026-11-07 | `b8ce8ed` | StanimirTenev | AI-pipeline cryptography rows SL-7000-7030 (model signing, Sigstore trust root, ML-BOM hashes) |
| 2026-11-07 | `80a8a03` | StanimirTenev | Merge branch 'measure-cdxgen' into v0.2 |
| 2026-11-07 | `d2793c9` | StanimirTenev | Real throwaway test keys for PEM rows; file_only outcome; scanner_error and per-row container timeout |
| 2026-11-07 | `db9e281` | StanimirTenev | GitHub presentation: README landing section, issue forms, PR template, keywords |
| 2026-11-06 | `98bfd04` | StanimirTenev | Measure cdxgen on GitHub's runners: run --shard, merge |
| 2026-11-06 | `27489af` | StanimirTenev | Adapters for v0.2: weak-family spellings, Semgrep CWE; version 0.2.0 |
| 2026-11-06 | `f58c552` | StanimirTenev | Keep the v0.1 results in results/v0.1.1/; v0.2 results go beside them |
| 2026-11-06 | `74cc8b3` | StanimirTenev | Before measuring v0.2: CycloneDX names, benchmark taxonomy, README |
| 2026-11-06 | `acc670b` | StanimirTenev | v0.2 wave 6: 59 rows from the scientific literature |
| 2026-11-06 | `e45b240` | StanimirTenev | v0.2 wave 5: 156 defect rows (misuse) and the TLS family |
| 2026-11-06 | `a5edb01` | StanimirTenev | Schema: defect decoys carry no right_template; end-to-end run test for a defect row |
| 2026-11-06 | `537c1a0` | StanimirTenev | v0.2 wave 4: 307 rows on the weak axis (classically weak algorithms and parameters) |
| 2026-11-06 | `fb63b58` | StanimirTenev | Schema 0.2: three scoring axes (quantum, weak, defect) |
| 2026-11-05 | `8d26750` | StanimirTenev | v0.2 wave 3: 362 rows for cloud KMS, Terraform, Vault, cert-manager, PKCS#11, keytool, PEM, OpenSSH, JWK |
| 2026-11-05 | `08665f7` | StanimirTenev | v0.2 wave 2: 292 rows for Rust, C/C++, PHP, Ruby, Kotlin, Swift, WebCrypto, Python ssl |
| 2026-11-05 | `5674881` | StanimirTenev | v0.2 wave 1: 798 rows from IANA registries, standards, library docs and vendor configs |
| 2026-11-05 | `9c5b10f` | StanimirTenev | Fairness fixes: CryptoScan's documented names, CipherIQ service discovery, split table |
| 2026-11-05 | `6f61b0b` | StanimirTenev | Results for six open-source crypto scanners, run in throwaway containers |
| 2026-11-05 | `8b1fed7` | StanimirTenev | README and CITATION.cff: the Zenodo DOI (10.5281/zenodo.23974515, all versions) |
| 2026-11-05 | `51dbd13` | StanimirTenev | 0.1.1: .zenodo.json for the archive; one licence in CITATION.cff (Zenodo could not load the list) |
| 2026-11-05 | `5e5f8e2` | StanimirTenev | CITATION.cff: repository URL |
| 2026-11-05 | `8489b43` | StanimirTenev | README limits beside the result; dev requirements; SL-0011 note |
| 2026-11-05 | `579f81c` | StanimirTenev | ShorList 0.1.0: schema, 30 rows (10 decoys), generator, qrp-mcp 0.44.0 result |

## What this is, and what it is not

- It **is** an adapter that the ShorList harness loads, and the maintainer merged it and
  then fixed a fixture-encoding gap we left behind (#7). The scoring path is real.
- It is **not** an endorsement, certification, audit, or approval of `cbom-tools`,
  FIBEMATE, or any algorithm in them. ShorList scores documents; it does not certify products.
- Do not write "certified by ShorList". Write "included in ShorList's scoring pipeline as
  the CBOM adapter", and keep the maintainer's own README caveats intact.

## How to re-check

```bash
gh api "repos/shorlist/shorlist/commits?per_page=100" \
  --jq '.[]|"\(.commit.author.date[0:10])|\(.sha[0:7])|\(.author.login)|\(.commit.message|split("\n")[0])"'
for n in 4 5 7; do gh api "repos/shorlist/shorlist/pulls/$n" --jq '"\(.number) \(.state) merged=\(.merged) \(.merged_at)"'; done
```

If the commit count or the author mix no longer matches this table, update the table rather
than adjusting the prose: the numbers are the claim.
