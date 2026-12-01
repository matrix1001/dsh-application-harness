---
name: application-harness-release
description: Use when releasing dsh-application-harness — version bump, curated release notes, clean-clone preflight, public snapshot, vX.Y.Z tag, GitHub Release workflow, post-release verification, and the next dev cycle. Not for ordinary feature work.
---

# Application Harness release

This is the operator path for publishing this repository. The authoritative rules and commands are [docs/DEVELOPMENT.md §4](../../docs/DEVELOPMENT.md#4-发布) and [architecture/12](../../docs/architecture/12-开发安装与发布.md#5-发布线); if this skill disagrees, they win. Update the docs first when the process changes.

Loading this skill authorizes no push, tag, force update, profile change, or data change. Every irreversible step needs its own explicit confirmation.

## Hard rules

- `dev` is local history; never push it.
- `master` is one snapshot commit per formal version; the tag points at that snapshot.
- Push `master` first, wait for CI green, then ask separately before pushing the tag. The tag triggers Release.
- Published tags and history are immutable. Only an unpublished snapshot may be corrected with `--force-with-lease`, after explaining why and getting confirmation.
- Release notes live in the annotated tag; the tag workflow reads them as the GitHub Release body. Do not add a changelog or per-version history file.
- Validate from a clean state: remove `lib/` and `*.tsbuildinfo`, or use a fresh clone outside this repository. An ancestor `node_modules` hides clean-clone failures.
- Workflows are code: run `node scripts/verify-workflows.mjs`. The `runner` context is invalid in workflow- and job-level `env`.

## Workflow

1. **Preflight** — [preflight.md](references/preflight.md): version, notes draft, clean-clone gate, browser, tarball, workflow and docs facts.
2. **Snapshot** — [publish.md](references/publish.md): build the public tree from the release commit; keep one snapshot commit.
3. **Push master** — report exact refs and checks, then wait for confirmation. Push only `master`.
4. **CI** — wait until every job is green. Do not push the tag while CI is red or running.
5. **Tag** — use `scripts/tag-release.mjs`; it refuses drafts, requires the target bundle on `master`, and creates the verbatim annotation. Report and ask for a separate confirmation.
6. **Post-release** — download the published asset, verify `.sha256`, install from the Release URL, and check the body.
7. **Next cycle** — bump `dev` to the next `-dev.0`; leave a local `dev-vX.Y.Z` marker.

Failure paths: [recovery.md](references/recovery.md).

## Stop and ask

Stop before:

- any push, tag push, or `--force-with-lease`;
- rewriting a published tag or snapshot;
- publishing notes that still contain draft markers or no compare link;
- changing a release artifact after the tag has been pushed.

## References

| Need | Read |
|---|---|
| Version, notes, clean-clone checks, workflow lint | [preflight.md](references/preflight.md) |
| Snapshot, tag, push sequence, post-release | [publish.md](references/publish.md) |
| Failed runs, clean-clone defects, force corrections | [recovery.md](references/recovery.md) |
