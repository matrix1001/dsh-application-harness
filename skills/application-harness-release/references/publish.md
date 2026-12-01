# Publish

Prerequisite: preflight is green and the release tree is committed on `dev`.

## 1. Snapshot

```sh
git worktree add --detach tmp/public-snapshot <release-commit>
tree=$(git -C tmp/public-snapshot write-tree)
commit=$(git commit-tree "$tree" -p master -m "Release X.Y.Z")
git branch -f master "$commit"
git worktree remove tmp/public-snapshot --force
```

Verify before tagging:

```sh
test "$(git rev-parse master^{tree})" = "$(git rev-parse dev^{tree})"
git ls-tree -r --name-only master | grep -E '^(\.claude|\.agents|\.codex|tmp|dist)/' && exit 1 || true
git show master:packages/bundle/app-harness/package.json | grep '"version"'
```

One snapshot commit per version. Its parent is the previous `master`; do not use the current `-dev.N` tree.

## 2. Local marker

```sh
git tag dev-vX.Y.Z <release-commit>
```

Local only, never push. It bounds the next release-notes draft.

## 3. Annotated tag

```sh
node scripts/tag-release.mjs --version X.Y.Z --notes tmp/release-notes.md
```

`tag-release` requires `master` to carry the target bundle version, validates the notes, creates the annotated tag with `--cleanup=verbatim` (without it Git strips Markdown headings as comments), and reads the annotation back. If it fails after creating the tag, it removes that tag. Use `--dry-run` to check first.

The tag message is the GitHub Release body. If notes change, delete the local unpublished tag and rerun the wrapper before any push.

## 4. Report and wait

Report the exact refs, commits, tag annotation, version, checks, and commands. Wait for explicit confirmation. A confirmation for the master push does not authorize the tag.

## 5. Push master

```sh
git push origin master
```

Only explicit `master`; never `dev`, `--all`, or `--mirror`.

For an unpublished snapshot correction, use the lease with the exact old commit and explain why and get confirmation first:

```sh
git push --force-with-lease=master:<old-commit> origin master
```

## 6. CI

Watch the CI run for the pushed master commit. Both `gate` and `browser-smoke` must be green. A release workflow run on a branch push means the tag trigger or workflow file is wrong; stop and fix it.

## 7. Tag push

Ask for a separate confirmation, then:

```sh
git push origin refs/tags/vX.Y.Z:refs/tags/vX.Y.Z
```

## 8. Release and post-release

The tag triggers the release workflow: tag/notes check, `release:check`, browser smoke, tarball acceptance, asset upload.

Then verify:

```sh
curl -fsSLO <release-asset-url>
curl -fsSLO <release-asset-url>.sha256
sha256sum -c matrix1001-dsh-application-harness-X.Y.Z.tgz.sha256
```

Install that URL into an isolated `DSH_HOME`/workspace/profile, confirm the bundle in `dsh.profile.bundles`, and boot it. Check the Release body matches the tag notes.

The tag is immutable. If body text is wrong, edit the GitHub Release body only.

## 9. Next cycle

```sh
node scripts/version.mjs X.Y.(Z+1)-dev.0
git add -A
git commit -m "chore(release): start X.Y.(Z+1)-dev.0"
```

Do not push `dev`.
