# Dogfood and merge

**First pass.** A first pass ends when the change is implemented, its
[checks](../../cmux-testing/references/local-vs-ci-validation.md) passed on the
pushed head, and the pull request into `kunal/setup` is open.

**Evidence.** A visual change needs a screenshot or a clip of the built app. Use
the `cmux-capture` skill and look at each frame: a blank or wrong one is a finding.

**When to merge.** The checks in [AGENTS.md](../../../AGENTS.md) that cover the
change must pass, and a review must find no open defect. A red that was there
before the change doesn't hold it, but say so on the pull request, with the
command and its output. If you merge before a check finished, say which.

**After the merge.** A push that changes `kunal/desktop/` publishes the Windows
installer; follow that run. The Mac release is started by hand.

**Say what you ran.** Name the head, the commands and the states you exercised. A
build or an empty capture is not an interaction result.
