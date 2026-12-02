# Upgrade runbook

One upgrade = one target platform line. Do not mix an optimization backlog into
the phases below; record optimization candidates and handle them after the
upgrade is green.

## Phase 0 — baseline

Record, do not change:

```sh
git status --short
git branch --show-current
node scripts/platform-line.mjs --check
node scripts/dsh-upgrade-scan.mjs
pnpm run typecheck
```

Load `dsh-doc`; confirm the installed runtime version with `cordis_inspect`
(`Runtime.getVersion`) and inspect the owning platform package before relying on
a behavior. A green `pnpm run build` alone is not a baseline.

Keep a short baseline note under `tmp/`:

- target version and why it is published;
- declared line vs installed line;
- known pre-existing failures (with the command);
- branch/tree state.

## Phase 1 — target and dry run

```sh
node scripts/platform-line.mjs --set <version> --dry-run
```

Inspect:

- root/package pins, engines and workspace entries it would move;
- packages that are not yet published (do not bypass without a decision);
- docs that still name the old line — historical "基于旧线" statements are
  intentionally skipped, live claims are not.

Then inspect the actual package diff between the installed old and new
`node_modules/@deepseek-ai/*` packages: versions, `package.json`, exported
types and changed entry points. Prefer package tarballs/declarations over prose.

## Phase 2 — mechanical adaptation

```sh
node scripts/platform-line.mjs --set <version>
node scripts/deps.mjs
node scripts/sync-platform-fixture.mjs --check
pnpm run typecheck
```

Classify every error:

| Class | Action |
|---|---|
| Generated artifact | Run the generator/check; do not hand-edit |
| Type/contract | Change the local contract first, then callers and tests |
| Behavior change | Read the platform owner and the repository invariant; decide before editing |
| Test fixture drift | Refresh only the generated fixture; keep local test intent |

Run `typecheck` before the full suite. Do not delete a failing test or usage just
to silence the new compiler.

## Phase 3 — generated artifacts and contracts

```sh
node scripts/verify-build-role.mjs
node scripts/generate-bundle-patch.mjs --check
node scripts/verify-platform-modules.mjs
node scripts/verify-api-snapshot.mjs      # after the build, never before
```

- Build first, then read/re-record the API snapshot. An incremental build can
  leave an unchanged declaration with an old timestamp; the tsbuildinfo is the
  freshness record, and a content-changing declaration needs a real rebuild.
- Regenerate the protocol shell only through `platform-line --set`; it is
  vendored and local edits are overwritten.
- Treat a dependency/peer contract change as a decision. A rule may need to
  follow the real import (as with Cordis in a view-only package), but the check
  must have a self-test and a reason; never silently drop the check.

## Phase 4 — behavior and data

Walk the changed surfaces in this order:

1. runtime: `CallOutcome`, caller identity, operation effects/exposure;
2. store: documents/collections/meta, transactions, import/export/backup;
3. host bridge: grants, policies, data plans, delegations, history/tasks;
4. app hosts: notes, todo, inbox, home, git-browser;
5. views: current element anchors, modal/menu semantics, virtualization.

Rules:

- no compatibility reader for an old schema;
- no silent migration; a data deletion needs an explicit target and confirmation;
- keep one owner per fact; do not add a second reader/writer;
- if a public API or persisted format changes, stop and record the decision
  before editing.

## Phase 5 — verification ladder

Run the cheapest checks first; stop at the first real failure:

```sh
pnpm run typecheck
pnpm exec vitest run <affected tests>
pnpm run test
pnpm run test:coverage
pnpm run build
pnpm run test:scripts                  # local git config may need GIT_CONFIG_COUNT=0
pnpm run check:docs
pnpm run release:check:isolated
pnpm run test:browser
node scripts/test-plugin-local.mjs --browser
```

Notes:

- `release:check` includes typecheck, docs, coverage, build, scripts, publint,
  contracts, platform, smoke and smoke-tooled. Do not repeat each inside the
  same run.
- The isolated wrapper is the reproducible local command; a daily profile can
  carry unrelated drift.
- Browser smoke uses the repository build. The tarball check installs the packed
  bundle and asserts the interactive shell; it is the only check that sees
  missing `files`/nested dependency/client asset failures.
- A tarball page check must use the **printed URL including its token**, not a
  constructed `http://127.0.0.1:port`.
- For a fresh profile, dismiss the preview/onboarding overlay before looking for
  the shell; the workspace picker is a shell state, not a blank page.

## Phase 6 — report and clean

Write `tmp/dsh-upgrade-<version>.md` with:

- target/declared/installed versions and commit/branch;
- behavior/contract changes and why;
- generated artifacts refreshed;
- commands run and exact results;
- intentionally not changed items;
- remaining release/manual steps and risks.

Clean only temporary material:

```sh
rm -rf tmp/plugin-e2e tmp/browser tmp/vitest-cache
```

The isolated gate creates its home and workspace with `mkdtemp` under the OS
temporary dir (`dsh-release-home-*`, `dsh-release-ws-*`) and removes them unless
`--keep` was passed; only clean leftovers from a crashed run.

Keep the report out of Git. Do not commit, tag or push without the normal
explicit confirmation.

## Definition of done

- declared line == installed line and fixture/shell/bundle patch in sync;
- typecheck, full tests, coverage policy and build green;
- scripts/docs/contracts/platform/smoke green under the isolated gate;
- browser smoke green; tarball browser check green when preparing a release;
- no compatibility shim, no unexplained snapshot update, no hand-edited
  generated section;
- upgrade report and cleanup complete.
