# SPDX-License-Identifier: GPL-3.0-only
"""Check one workflow against OpenSSF Scorecard's npm packaging matcher.

The Packaging check reports -1 ("no GitHub/GitLab publishing workflow
detected") when no workflow looks like it publishes to npm. The detector is
`checks/fileparser.IsPackagingWorkflow`, which for npm requires one job whose
steps contain both:

  (a) `actions/setup-node` with `with: registry-url: https://registry.npmjs.org`
  (b) a step whose `run` matches `npm.*publish`

Both must be in the same job. This script reproduces exactly that shape test so
a change to `.github/workflows/publish.yml` can be checked locally instead of
waiting for the weekly Scorecard run, which only scores the default branch.

It is a check of the shape, not a re-implementation of Scorecard: it does not
score anything, and it does not check that the workflow has ever run.

Usage:
    python scripts/scorecard-packaging-shape.py .github/workflows/publish.yml

Exit codes:
    0  some job matches the npm packaging shape
    1  no job matches (Scorecard would report "not detected")
    2  usage error, or the file is not a YAML mapping with `jobs:`
"""
import re
import sys

import yaml

NPM_REGISTRY = "https://registry.npmjs.org"


def describe(path):
    with open(path, "r", encoding="utf-8") as fh:
        doc = yaml.safe_load(fh)
    if not isinstance(doc, dict):
        print(f"not a workflow mapping: {path}", file=sys.stderr)
        return 2
    jobs = doc.get("jobs") or {}
    if not isinstance(jobs, dict) or not jobs:
        print(f"no jobs in {path}", file=sys.stderr)
        return 2
    for job_name, job in jobs.items():
        steps = (job or {}).get("steps") or []
        has_setup = False
        has_publish = False
        for step in steps:
            step = step or {}
            uses = str(step.get("uses") or "")
            if uses.startswith("actions/setup-node"):
                with_ = step.get("with") or {}
                if str(with_.get("registry-url") or "").strip() == NPM_REGISTRY:
                    has_setup = True
            if re.search(r"npm.*publish", str(step.get("run") or "")):
                has_publish = True
        print(
            f"job={job_name} setup-node+registry-url={has_setup} "
            f"npm-publish={has_publish}"
        )
        if has_setup and has_publish:
            print(f"MATCH job={job_name}")
            return 0
    print("NO PACKAGING WORKFLOW DETECTED")
    return 1


def main(argv):
    if len(argv) != 2:
        print(__doc__.strip().splitlines()[-3:], file=sys.stderr)
        return 2
    return describe(argv[1])


if __name__ == "__main__":
    sys.exit(main(sys.argv))
