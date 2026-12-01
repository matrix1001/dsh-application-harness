# Upgrade traps

These are recurring failure shapes, not a version history. Reproduce, then fix
the cause; do not add a version-specific fallback.

## Environment

| Symptom | Cause | Action |
|---|---|---|
| `git init` or `git show` fails in script tests with missing `GIT_CONFIG_KEY_0` | local Git config pollution | prefix with `GIT_CONFIG_COUNT=0`; do not change the tests |
| `release:check` platform step says a row package is not installed | daily `DSH_HOME` profile drift | use `pnpm run release:check:isolated`; do not edit the daily profile to make a gate pass |
| workspace is under the repository | `DSH_WORKSPACE` default/discovery | point it outside the repository; the launch preflight refuses an in-repo workspace |
| browser opens a blank page from a boot check | constructed URL dropped `dsh web`'s `?token=...` | parse and use the full printed URL |
| fresh profile never shows the app shell | preview/workspace overlay | dismiss the preview (`继续`/`Continue`); treat the workspace picker as a shell state |
| pnpm cannot open its store database | store permissions/environment | use `--store-dir .pnpm-store`; do not hand-edit the store |

## Generated artifacts

| Symptom | Cause | Action |
|---|---|---|
| API snapshot reports STALE | declaration older than source after a warm incremental build | rebuild the affected project (`--force` when content changed); do not re-record a stale tree |
| API snapshot diff contains class-private fields | `.d.ts` carries private members | snapshot normalization strips them; verify the strip self-test |
| platform fixture diagnostics drift | installed platform line changed | refresh the fixture baseline; a fail-closed `--update` must have a reason |
| bundle patch/deployment drift | generated rows or order edited by hand | run `generate-bundle-patch.mjs`; never hand-edit the generated section |
| build-role says a view package lacks Cordis | contract still assumes an import that does not exist | decide the rule; if conditional, harden the scanner and self-test it; do not add a phantom peer silently |

## Validation

| Symptom | Cause | Action |
|---|---|---|
| full suite green, installed tarball blank | tarball missing client asset/nested package | run `test-plugin-local.mjs --browser`; inspect `files` and nested closure |
| coverage floor misses by <1% after a refactor | new branches, not necessarily real gaps | add a focused test for the new behavior; avoid an unexplained `v8 ignore` |
| `repo test` passes but scripts fail | script tests spawn Git/system tools | check `GIT_CONFIG_COUNT`, cwd and isolated temp paths; do not skip the script suite |
| gate green but browser UI breaks | gate does not run the browser lane | run `pnpm run test:browser`; keep stable `data-*` anchors |
| local daily profile works, isolated gate fails | hidden dependency on daily data/profile | isolated paths are the release truth; fix the deployment, not the daily profile |

## Repository safety

| Symptom | Cause | Action |
|---|---|---|
| `AGENTS.md` changed or `CLAUDE.md` no longer a symlink | editing/agent overwrite | restore from HEAD and keep `CLAUDE.md -> AGENTS.md`; never commit a pointer replacement |
| cleanup deletes real app data | broad `rm` or inferred home path | only explicit temp paths; data deletion needs a target and confirmation |
| upgrade "fixes" old data by keeping both readers | compatibility reflex | delete/replace the old layout explicitly; no dual reader |

When a trap is genuinely new, add the **symptom → cause → action** row here.
Do not add a package version or a narrative of one release.
