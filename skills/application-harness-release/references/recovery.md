# Recovery

## Workflow run with zero jobs

A failed run with no jobs and the file path as its name means GitHub rejected the workflow file. Read the annotation on the run page.

The known class is `${{ runner.* }}` in workflow- or job-level `env`. The `runner` context exists only inside steps. Fix it by exporting the values from a step into `$GITHUB_ENV`, or by setting the values in the step that needs them. Run `node scripts/verify-workflows.mjs` and `pnpm run test:scripts`.

If the invalid workflow is in an unpublished snapshot, correct the snapshot and force-push with a lease after confirmation. If the tag was already pushed, do not rewrite it: publish a new patch version.

## Clean-clone typecheck failure

`release:check` passes locally but CI reports a missing workspace module. Stale `lib/` hid it. Reproduce with all build outputs removed:

```sh
find packages apps -type d -name lib -prune -exec rm -rf {} +
find . -name '*.tsbuildinfo' -not -path './node_modules/*' -delete
pnpm run typecheck
```

A consumer package needs a TypeScript project reference to every workspace package it imports. A reverse reference that exists only for tests makes the project graph cyclic; remove it and let the test program resolve the test-only import. Then confirm the solution builds from no declarations.

Do not test this from a worktree inside the repository: TypeScript climbs to the parent `node_modules` and finds the main checkout's declarations.

## Scaffold fixture failure

`new-app-scaffold` builds a verification root with symlinks to the real projects. A new project reference in the copied tsconfig needs the same sibling symlink, and new declarations belong in `requireBuiltDeclarations()`.

## Failed release run

Read the failing job annotation first; do not assume the assets are at fault. Distinguish:

- workflow syntax/context error: fix the workflow; a published tag cannot use the fixed file, so release a new version;
- product/test failure: fix on `dev`, re-run the release cycle;
- infrastructure failure: re-run the workflow if the checked-out tag content is still correct.

Never move or delete a published tag. The Release body can be edited independently.

## Force correction

Only for an unpublished snapshot. State why, name the expected remote commit, get confirmation, and use the lease:

```sh
git push --force-with-lease=master:<expected-commit> origin master
```

Recreate the local tag with `scripts/tag-release.mjs` after the new snapshot, then repeat the master → CI → tag confirmations. No raw `--force`.
