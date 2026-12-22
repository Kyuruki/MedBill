# Review instructions

The worst failures here are a wrong dollar figure or multiple shown to a patient, a letter arguing a charge we haven't verified, and anything from a bill being stored, logged or returned. Those are always Important. So is anything that could write to `fee_schedule` or `clfs_fee_schedule`.

- A claim about behavior needs a file and a line as evidence.
- If a bug is part of a pattern, say so, so every case gets fixed.
- When extraction, units or rate lookup changes, check the misreads listed under "Traps" in `buildguard/CLAUDE.md`.
- When an endpoint changes, check that auth still runs before the body is read, and that `SECURITY.md` still matches.
- A test that was weakened, skipped or deleted needs a reason in the PR. Without one, that is Important.
- Skip lockfiles, `render-src/`, and anything CI already checks.
- Style and naming are a Nit. Report five at most.
