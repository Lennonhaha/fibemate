# Side-channel risk register

Status: documentation only. Nothing in this file changes a runtime path, and no
number here is a certification.

The point of the page is to answer three questions per component: what backend
actually runs, how far it has been measured, and what this project does **not**
claim. A green test is evidence about one measurement, at one sample size, on
one machine; it is not a property of the algorithm.

Scope and limits for every claim on this page: `docs/research/sca-claims.md`.
That file is the single source of truth; this page is the per-component view.

## 1. Components

| Component | Backend in production | What has been measured | What we do not claim |
|---|---|---|---|
| ML-KEM-768 | native (`/health` reports `mlkem.backend=native`) | TVLA v2 Enhanced, N=10,000, on the native path | No claim for the pure-JS copy; no claim against physical (power/EM) attackers; no claim of resistance to second-order analysis |
| SM2 | JS in `www/`, native in the service path | TVLA on the JS reference path: first-order 5/5, higher-order 20/20, N=5,000; `verify` \|t\| = 0.10, `decrypt` \|t\| = 0.16 | First-order TVLA passing does not bound second-order or chosen-input attacks; the JS path is not constant-time against a JIT adversary |
| SM4 | JS (`www/crypto/sm4-browser.js`), declared `backend: 'js-reference'` | KAT vectors (GB/T 32907-2016) and GCM tamper detection only | No timing claim at all: the 8-bit S-box is a table lookup, so cache-line effects are expected. Not evaluated for DPA/CPA |
| SM3 | JS | KAT | No timing claim |
| FPGA NTT | RTL, logic simulation | Functional vectors | No physical measurement: no power trace, no EM trace, no TVLA on hardware |

Two consequences follow directly from the table.

- "Native" describes which code ran, not how strong it is. The native ML-KEM
  path has timing evidence; it has no power analysis evidence.
- The JS components exist to make the algorithms inspectable and testable in a
  browser. They are reference implementations, and the pages that host them now
  say so.

### 1.1 SM4 bit-sliced direction (P2 reference, not implemented)

The SM4 row above is unchanged: the current SM4 is an 8-bit table lookup with no timing
claim. For the P2 bit-sliced constant-time item only, **ePrint 2026/3520** (*Lowering
Depth for Large Substitution Boxes: Depth-9 Record for AES over {AND, XOR, XNOR}*, Baek
et al.; as-of 2026-12-27) reports a pure two-input `{AND, XOR, XNOR}` circuit for the SM4
S-box at depth 9, down from depth 19 (Saarinen, SECRISC-V 2020) and depth 16 (Volokitin,
cited in ePrint 2026/3520; as-of 2026-12-27). The paper's 975-gate figure is for the AES S-box, not SM4. This is an author
claim, not reproduced here: no bit-sliced SM4 implementation exists in this repository,
and no measurement has been taken against one. It is listed only as a depth reference
should the P2 work start.

## 2. Capability boundaries (claims corrected on 2026-12-07)

These four statements circulated in review notes and are wrong in ways that
would mislead an implementer. They are kept here because the correction is more
useful than the original claim.

| Claim | Why it is wrong | What is true |
|---|---|---|
| "WASM has no JIT, so it gives constant-time execution" | V8 tier-compiles Wasm (Liftoff, then TurboFan for hot code); scheduling, inlining and register allocation change with the workload | Wasm narrows the optimization surface (no GC pauses, no hidden prototype lookups) but provides no timing guarantee. Type-level enforcement (for example `ct-wasm`) is a different mechanism: it rejects secret-dependent control flow at compile time |
| "AES-NI or ARMv8 Crypto Extensions accelerate SM4" | AES-NI implements AES round functions only. SM4 instructions arrive with ARMv8.4 `FEAT_SM4` (`SM4E`, `SM4EKEY`) | Hardware SM4 requires CPU support, kernel awareness and a compiler that emits the instructions. None of that is a property of "having AES-NI" |
| "Bitslicing is impossible in JavaScript, it must move to Rust/WASM" | 32-bit bitwise operators give 32 lanes natively; the SM4 S-box has published composite-field Boolean circuits | Bitslicing in JS is possible and slow, roughly an order of magnitude or worse. The correct conclusion is "performance is unacceptable for production", not "the language cannot express it" |
| "Refuse to start when the native backend is absent: call `process.exit(1)` in the library" | Browsers have no `process`; the KAT pages run this code in a browser, so the guard would white-screen the pages that exist to test it | A library declares capability (`backend`, `constantTime`); the service entry point decides whether a reference backend is fatal for that deployment |

The last row is the one with operational consequences: capability declaration
belongs to the library, the decision to refuse belongs to the application.

## 3. Where the evidence stops

TVLA answers a narrow question: with this sample size, on this device, is there
a statistically detectable difference between the two input classes. It does not
answer what a stronger attack model would find.

External work worth reading. The items below reached this repository as review notes or
ePrint briefings; none has been read in full here, and no experiment has been run against
this code unless stated. They are pointers, not citations.

- A 2026 report on second-order DPA against first-order Boolean masking of HQC,
  described in those notes as recovering a key from thousands of traces (tens in
  the non-profiled setting). The claim that matters is narrower than the numbers:
  first-order masking did not hold under a second-order attack.
- A EUROCRYPT 2025 result on masking under the random probing model, described as
  achieving `2^k`-level security at `O(|C| * k^2.8)`.
- **ePrint 2026/3601** (*Wavelet Scattering Transform for Correlation Power Analysis of
  ML-KEM Pair-Pointwise Multiplication under Temporal Countermeasures*, Yliess Menet;
  as-of 2026-12-27): on public Cortex-M4 single-multiplication traces, the author reports
  that WST preprocessing recovers non-profiled CPA correlations under random delay and
  clock jitter where re-alignment and spectral baselines fail; WST was the only tested
  baseline to survive clock jitter. The implication for the audit baseline is that random
  delay and clock jitter are not reliable countermeasures on their own, and WST belongs in
  the non-profiled baseline. Status here (2026-12-31): tracked as a CPA preprocessing
  control baseline on the public-dataset analysis line, with the object limited to the
  official Zenodo record 18681117 artifact (`docs/research/sca-calibration-baseline.md`).
  Author claim, not reproduced here; no WST result is claimed and no trace experiment has
  been run against this repository.

None of these results has been run against this repository. They matter here for one
reason: they separate "no leak detected at first order" from "no leak exists".
Our own documentation used to blur that line.

## 4. Artifacts worth reading

None of these has been read in full here, and none has been run against this
repository. They are listed because each ships an open artifact, not because
their results have been reproduced. All of them concern ML-KEM; the internal
label used in some review notes for our own implementation does not appear in
the external literature and is not used here.

| Artifact | What it provides | Where it would touch this project | Status |
|---|---|---|---|
| RIC (Randomize Invalid Coefficients) | A light countermeasure aimed at the decapsulation re-encryption step, that is, at SCA-CCA rather than at first-order timing | The ML-KEM decapsulation path; recorded as identified, not implemented | Pointer, original not read here |
| HOPE-MLKEM | A configurable open full-hardware ML-KEM with higher-order side-channel protections, including RTL and evaluation tooling | The FPGA line, which today has functional vectors only; a candidate comparison architecture before any physical measurement | Pointer, original not read here |
| PERSEUS | Verification of masked circuits under the random probing model (SNI gadgets) | A future hardware masking design only. It does not verify software blinding of the kind used in the JS path, so it is not an upgrade path for the current masking | Pointer; the model does not transfer to the current masking |
| PQMZ | A Falcon variant with a ROM reduction to standard Falcon under EUF-CMA | A methodology template: a construction introduced during migration needs its own proof, not the parent scheme's | Pointer, original not read here |
| BF-CBOM | Orchestration of several CBOM generators, with discrepancies reported between them | The same shape as the cbom-tools work and the ShorList adapter: cross-tool diffing is more informative than trusting one generator | Pointer, original not read here |
| Hidden Ciphers | A rule base plus a scanner for cryptographic asset discovery | A comparison point for the cbom-tools detection rules. Its coverage figure is relative to the authors' own reference list, which they describe as incomplete, and the scan targets Ruby, Go and configuration files | Pointer, original not read here |

## 4.1 Development-only strict mode (`FIBEMATE_KEM_STRICT=1`)

The reference ML-KEM code has a development/test switch named
`FIBEMATE_KEM_STRICT`. When it is set to `1`, `polyToMsg`, `byteEncode` and
`compress` perform range checks on secret coefficients and throw when a value
falls outside the expected domain.

Those checks branch on secret coefficient values. **Enabling the switch
therefore breaks the constant-time property of the reference path.** It exists
for negative tests and debugging only. Production deployments must leave it
unset (the default); a deployment that sets `FIBEMATE_KEM_STRICT=1` must not
claim constant-time behaviour, even if the ordinary timing tests pass.

## 5. Next steps, in dependency order

| Step | Depends on | Done when |
|---|---|---|
| Record the backend on every crypto entry point (`backend`, `constantTime`) | nothing | every entry point returns the fields; pages render the reference banner |
| Add a second-order moment check to the TVLA harness as a non-blocking channel | step 1 | the harness prints second-order \|t\| alongside first-order for the same traces |
| Stabilise the nightly TVLA verdict (rerun once on failure, or raise N) before enforcing | step 2 | five consecutive green nights, or every red attributed to a specific commit |
| Move the ruler from shadow mode to a blocking gate | nightly stability | the shadow flag is gone and the gate documentation states the verdict semantics |
| Measure native-path per-coordinate decapsulation timing | native addon build + quiet host | a recorded `--timing` run with `native=true`; **not done today** (the current 1088-coordinate run is `native=false`, pure-JS reference path) |
| Evaluate a masking scheme under a stated leakage model | steps 2-4 | a written model, a claimed bound, and a reproduction command |

Software-layer measurement-floor status (#1050 per-arm declarations, #961
scheduled-control gap, #960 control-crossing policy) is recorded in
`docs/research/r1-software-measurement-floor.md`.

Step 1 is what this change implements. Everything after it needs its own
evidence; none of it is claimed today.

## 6. Reporting

If you find a side-channel issue in this repository, open a security advisory
rather than a public issue. What helps most is the shape of the experiment:
device, sample count, input classes, statistic, and the traces or a hash of them.
A claim without a reproduction command is treated as a hypothesis, including
claims made by this document.

## 7. Registered observations

### O-1 — Public metadata carries private state

| Field | Value |
|---|---|
| Source | ePrint 2026/3228, *On the (In)Security of Zero-Knowledge Quantized Inference* (Jiayi Xu et al.; title and authors checked at the ePrint page on 2026-12-11) |
| Author-reported effect | Publishing quantization parameters (per-tensor scales and zero points) as public metadata raises transferred adversarial-example success from 48.5% to 70.2% against an image classifier, and jailbreak success from 11.5% to 44.6% against an LLM |
| Status here | author claim, **not reproduced** in this repository; says nothing about any FIBEMATE component |
| Why it is registered | same shape as our range-check argument: a value that is public *for verification* is also an input to the adversary's model of private state. Any future proof-of-inference or attestation path must state which values are public and what they reveal |
| Numbering | registered here as observation `O-1`; no T-series number is claimed. The T-series lives in `docs/research/falcon-sidechannel-threat-model.md` and currently ends at `T13` |
