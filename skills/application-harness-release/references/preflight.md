# Preflight

Run on `dev`. Read [docs/DEVELOPMENT.md §4](../../../docs/DEVELOPMENT.md#4-发布) before starting.

## 1. Version

```sh
node scripts/version.mjs X.Y.Z
git add -A
git commit -m "chore(release): application-harness X.Y.Z"
```

All publishable packages move together; the Typert shell stays on the platform line. Update README and DEVELOPMENT asset URLs and `.sha256` names in the same commit.

## 2. Notes

```sh
node scripts/release-notes.mjs --version X.Y.Z --previous vPREV > tmp/release-notes.md
```

The default `--since` is the highest local `dev-v*` marker below the target. Curate the draft:

- remove the draft notice and commit hashes;
- rewrite commit subjects into user-facing Chinese;
- keep the `##` sections that apply;
- keep the compare link;
- add highlights and the verification boundary.

Validate before using it:

```sh
node scripts/verify-release-notes.mjs --version X.Y.Z tmp/release-notes.md
```

## 3. Clean state

A checkout with stale `lib/` or `*.tsbuildinfo` can pass while CI fails. Remove them first:

```sh
find packages apps -type d -name lib -prune -exec rm -rf {} +
find . -name '*.tsbuildinfo' -not -path './node_modules/*' -delete
pnpm run release:check
pnpm exec playwright install chromium   # only when the browser lane lacks it
pnpm run test:browser
node scripts/test-plugin-local.mjs
node scripts/verify-release-tag.mjs vX.Y.Z
node scripts/verify-workflows.mjs
```

A worktree inside the repository still sees the parent `node_modules`; use a clone outside the repository, or remove the main checkout's build outputs as above.

## 4. Facts and report

Check README/DEVELOPMENT against the release: asset URL, `.sha256` name, platform line, app list, install commands. Run `pnpm run check:docs`.

Report before any push:

- refs, commit, tag, version;
- every command and result;
- notes validation;
- known gaps (platform, browser, real model calls).

Wait for the master confirmation. Do not treat this report as tag authorization.
