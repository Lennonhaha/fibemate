# R1 software-layer measurement floor: #1050, #961 and #960

**Status.** Research record, as of 2026-12-31 on `main`
`5cf424509187457ecb5b1824dc9eb4fca1f17544`. Documentation only: this note changes
no runtime code, workflow or gate policy. Scope and claims are governed by
`docs/research/sca-claims.md`.

<!-- verifact: begin disposition=narrative why="R1 软件层研究记录：实测地板来自 issue #1050 引用的 hosted runner 一次运行 run 50621812903（commit 3a09883，20000 样本/组 × 5 次），原始 JSON 仅在 GitHub Actions artifact、未随仓留存，无法独立复核；delta_min、n_cal、n_run 等是 tvla-arm-policy/v1、tvla-arm-calibration/v1、tvla-four-arm-acceptance/v1 的策略声明与验收门槛，不是本仓新增测量结果；本段汇总 #1050/#961/#960 状态，避免 verifact 把策略数字误绑到无关 artifact 字段" -->

## 1. The software-layer floor and its formula

The software-layer timing TVLA gate measures four fml-dsa arms:
`ctAdd+ctSub`, `NTT`, `invNTT` and `modMul (Barrett)`. The per-arm policy
`tvla-arm-policy/v1` in `scripts/lib/tvla-arm-policy.cjs` declares the smallest
per-sample effect each arm claims to detect:

| arm | per sample | k | declared delta_min | route |
| --- | --- | ---: | ---: | --- |
| ctAdd+ctSub | 1 ctAdd + 1 ctSub | 1 | 25 ns | stabilise-control |
| NTT | 1 ntt call | 1 | 1000 ns | natural-us-effect |
| invNTT | 1 invNtt call | 1 | 2000 ns | natural-us-effect |
| modMul (Barrett) | 200 modMul calls (batch) | 200 | 5000 ns (200 x 25 ns) | batch |

The effective value is
`delta_min = max(delta_min_declared, 2 * timer_granularity)`: a 100 ns Windows
tick lifts `ctAdd+ctSub` to 200 ns, while the other declarations already exceed
that. `single_op_equivalent_ns` prints 25 ns for `modMul` so the 200-call batch
cannot hide its per-operation claim; an arm never borrows another arm's
`delta_min`. The statistic threshold stays 4.5, the FAIL floor stays
`max(noise_floor, delta_min)`, and PASS / FAIL / INCONCLUSIVE labels are
unchanged. A run is resolved only when
`noise_floor < delta_min AND control |t| < 4.5`.

## 2. #1050: per-arm declaration landed; ACCEPT is not recorded

- Issue #1050, "tvla: the measurement floor is 300-1300 ns against a 25 ns
  delta_min on hosted runners", was closed on 2026-12-30T06:58:02Z. It was
  implemented by PR #1112, merged 2026-12-30T06:55:54Z (merge commit
  `a3009ee9abc7b08768e7aab78b9c621a062dcbd3`, head
  `90369b3e539e4e08d0705b3a54b89b5ee3ea1b8a`, base
  `b14f4c05ebc4ac3dab0dc69c4636d29c1b9487f9`, 14 files).
- Historical hosted-runner measurement quoted by #1050: run `50621812903`,
  commit `3a09883`, 20000 samples/group over 5 runs, NTT 314.14 ns, modMul
  (Barrett) 365.82 ns, ctAdd+ctSub 5.57 ns with control `|t| = 11.7444`,
  invNTT 1307.98 ns, against one global 25 ns `delta_min`. The raw JSON exists
  only as a GitHub Actions artifact, not in this tree, so it cannot be
  independently recomputed from the repository.
- Calibration is written by `scripts/tvla-arm-calibration.cjs` as
  `tvla-arm-calibration/v1`: runner, commit, time, timer granularity, control SE
  at `n_cal = 1200` (kept separate from `n_run = 20000`), and
  `measurement_impl_sha256` over the harness, stats, resolved verdict, policy
  and gate files. Any edit to those files makes an older record stale.
- Acceptance is judged by `scripts/tvla-four-arm-acceptance.cjs`
  (`tvla-four-arm-acceptance/v1`): per arm, at least 5 consecutive passing gate
  reports across at least 3 distinct commits, each row matching the declared
  k / batch / delta_min at the report's own timer granularity with
  `samples_per_group >= n_run`, plus a non-stale calibration for the current
  implementation. Local reports (`commit=null`) and old-shape reports are shape
  failures (exit 4), not runs.
- Implementation landing and issue closure are not acceptance. No in-tree
  ACCEPT output is recorded by #1112 or by this note.

## 3. #961: scheduled-nightly controls remain open

Issue #961, "tvla: calibrate per-arm delta_min and decide scheduled-job control
placement", remains OPEN. #1112 covered items 1, 2, 3 and 5; item 4 is not
covered. The scheduled `nightly-phase2.yml` run (`0 6 * * *`) executes the TVLA
live gate, summary, ruler, ruler verdict, ruler upload, TVLA arm calibration,
gate upload and digest; it has no pre-measurement C1-C5 / C1-C11 controls. The
`tvla-effect-floor.yml` job `Resolved-gate controls (C1-C11 + mutations)` runs
only on `pull_request` and `workflow_dispatch`, not on schedule. This note
changes neither workflow.

## 4. #960: control-crossing policy after #977

Issue #960 (P2) remains OPEN. After #977 `noisy_control` is a flag, not a
universal veto. The current decision layer in `scripts/lib/tvla-resolved.cjs`:

- Both `t` and `tWelch` breach and effect `>= max(noise_floor, delta_min)`:
  FAIL, with `noisy_control=true` possible.
- Both breach and effect `< noise_floor`: INCONCLUSIVE
  `insufficient-resolution`.
- Both breach, `noise_floor <= effect < delta_min`, control `|t| >= 4.5`:
  INCONCLUSIVE `control-crossing`.
- Exactly one statistic breaches: INCONCLUSIVE `estimator-conflict`, taking
  priority over `control-crossing`.
- Neither breaches and effect `>= threshold`: INCONCLUSIVE `ambiguous-effect`.
- Neither breaches and control crossed 4.5, with effect below the threshold:
  INCONCLUSIVE `control-crossing`.
- `cache-asym` is a target-side observation (median `|t| = 4.8134`, maximum
  6.263, control 0.5797), not modMul control noise. No candidate has been
  selected and no code is changed here.

## 5. CPA preprocessing control baseline (ePrint 2026/3601)

The Wavelet Scattering Transform (WST) from ePrint 2026/3601 is recorded
separately in `docs/research/sca-calibration-baseline.md` as a planned CPA
preprocessing control baseline on the public-dataset analysis line. Its object
is limited to the official Zenodo record 18681117 artifact
(`ml-kem-512_unprotected.h5`, MD5 `27cfc748b69b2a6b12a94ca82f002995`); the
tampered local copy is excluded. The author claim is not reproduced here and no
WST result is claimed. See also non-claim N8 in `docs/research/sca-claims.md`.

## 6. Physical TVLA Q4 2026 deferred

C11 in `docs/research/sca-claims.md` is unchanged: no physical power/EM
measurement is claimed. Physical acquisition calibration and physical TVLA were
scheduled for Q4 2026 and are marked deferred because the CH340G 5V level
mismatch blocks the target link, pending CP2102/FT232 replacement. The boundary
statements in `docs/research/sca-calibration-baseline.md` and
`docs/security-limitations.md` carry the same deferral.

## 7. What this does not establish

- Not an acceptance record for #1050: there is no in-tree ACCEPT output, and
  the raw measurement JSON is not in this tree.
- The `delta_min` declarations are policy, not new measured floors; the only
  measured figures quoted here are the historical #1050 numbers above.
- Does not close #961 or #960, and changes no workflow, verdict code or gate
  policy.
- Does not establish any physical TVLA, power or EM result, and does not
  reproduce the WST result.

<!-- verifact: end -->
