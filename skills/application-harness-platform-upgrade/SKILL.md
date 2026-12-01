---
name: application-harness-platform-upgrade
description: Use when moving dsh-application-harness to a new published DSH platform line or adapting the repository after a DSH upgrade — platform-line --set, version diff, generated artifacts, API/contract changes, isolated gates, and the transient upgrade report. Not for ordinary feature work, release/tag operations, or application authoring.
---

# DSH platform line upgrade

This skill is the operator path for one repository-wide DSH platform upgrade.
It owns the **sequence and stop conditions**; platform facts come from `dsh-doc`,
repository invariants from `application-harness-maintenance`, and publishing from
`application-harness-release`. Do not duplicate their rules here.

Loading this skill authorizes no file edit, dependency install, profile change,
data deletion, commit, or push. The repository's normal confirmation rules still
apply.

## Hard rules

- **Green before better.** Restore compile/test/contracts on the new line first.
  Optimization, cleanup, accessibility and performance are a separate phase; do
  not let them expand the upgrade before the upgrade itself is proven.
- **No compatibility shims.** Do not keep old schemas, old wire forms, dual
  readers, version fallbacks, or "in case the old line returns" branches.
- **Generated files are generated.** Platform fixture, protocol shell, bundle
  patch, deployment rows, API snapshot and tsbuildinfo have a single generator
  or checker. Regenerate or fail; never hand-edit generated sections.
- **No platform copy.** Use the installed platform package as the source of
  truth; do not create a local fork of a platform service.
- **Data and profiles are not code.** Deleting data, changing a persisted
  schema, or touching the daily profile needs its own explicit decision.
- **Verify from a known state.** A warm `lib/` or a daily `DSH_HOME` can make a
  broken upgrade look green. Use the isolated paths in the runbook before
  claiming success.

## Workflow

1. **Baseline** — record branch, clean/dirty tree, declared line, installed line,
   and current failures. Load `dsh-doc` and confirm the actual runtime version.
2. **Target** — confirm the target is published; run the platform-line dry run;
   inspect the package/version diff before editing.
3. **Mechanical adaptation** — update the line, install, refresh fixture and
   shell, then make `typecheck` pass. Classify each error as generated artifact,
   type contract, or behavior change.
4. **Contracts and generated artifacts** — API snapshot, bundle patch,
   deployment descriptor, build-role and dependency edges. Record every public
   surface change as a decision, not as an accident.
5. **Behavior and data** — runtime/store/client semantics, then app hosts and
   views. Stop for public API, persisted format, retained-data or permission
   changes. No silent migration.
6. **Verify** — the ladder in the runbook, ending with the isolated release gate,
   browser smoke and the tarball browser check.
7. **Report and clean** — write a transient report under `tmp/`; remove temporary
   homes, tarballs and backups; do not commit the report.

Start with the detailed [upgrade runbook](references/runbook.md). Known failure
shapes are in [traps](references/traps.md).

## First commands

```sh
node scripts/dsh-upgrade-scan.mjs          # facts, drift, gate artifacts
node scripts/platform-line.mjs --check     # declared line consistency
node scripts/sync-platform-fixture.mjs --check
pnpm run typecheck
```

The scanner is advisory by default: it prints what is drifted and which checks
need attention. `--strict` makes drift or a failed artifact check exit non-zero;
`--json` is for a script or an agent report.

For the final gate, prefer:

```sh
pnpm run release:check:isolated
```

It bootstraps a temporary `DSH_HOME`, profile and workspace, sets
`GIT_CONFIG_COUNT=0`, and runs the normal gate; the daily profile is untouched.

## Stop and ask

Stop before:

- changing a public API, wire protocol, persisted schema, retention policy or
  deletion behavior;
- changing the daily `DSH_HOME` profile, installing into it, or deleting app data;
- accepting a dependency/peer contract change that the gate currently forbids;
- weakening a check, raising a coverage floor, or adding an unconditional
  `v8 ignore` to make the upgrade green;
- pushing or tagging. This skill never authorizes a push.

State the target, the proposed edit, the evidence, and the risk; wait.

## Anti-patterns

- Editing `AGENTS.md` wholesale or replacing it with a pointer; it is the
  repository's source of rules and `CLAUDE.md` is its symlink.
- Treating the upgrade scanner, a stale audit file, or a prior session's
  narration as current state.
- Updating the API snapshot before the build that produced the declarations.
- Fixing a type error by deleting the declaration, the usage, or the test.
- Adding a fallback for an old platform version "to be safe".
- Reading a local profile failure as a code failure, or a green boot as a
  green browser UI.

## References

| Need | Read |
|---|---|
| Phase-by-phase commands and evidence | [runbook.md](references/runbook.md) |
| Known environment and generated-artifact traps | [traps.md](references/traps.md) |
| Repository invariants, cleanup and A/B decisions | [maintenance skill](../application-harness-maintenance/SKILL.md) |
| Release, snapshot and tag rules | [release skill](../application-harness-release/SKILL.md) |
| DSH platform API facts | `dsh-doc` skill |

The scanner source is [dsh-upgrade-scan.mjs](../../scripts/dsh-upgrade-scan.mjs);
the isolated wrapper is [release-check-isolated.mjs](../../scripts/release-check-isolated.mjs).
