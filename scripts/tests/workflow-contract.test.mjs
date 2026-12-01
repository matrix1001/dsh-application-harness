import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { workflowProblems } from '../verify-workflows.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WORKFLOWS = join(ROOT, '.github', 'workflows')

test('repository workflows parse and keep runner context out of workflow/job env', () => {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/u.test(file)).sort()
  assert.ok(files.length > 0, 'no workflows found')
  for (const file of files) {
    const problems = workflowProblems(readFileSync(join(WORKFLOWS, file), 'utf8'))
    assert.deepEqual(problems, [], file)
  }
})

test('workflowProblems flags the runner context in workflow and job env', () => {
  const bad = `name: Bad
on: push
env:
  ROOT: \${{ runner.temp }}
jobs:
  build:
    runs-on: ubuntu-latest
    env:
      HOME: \${{ runner.temp }}
    steps:
      - run: echo hi
`
  const problems = workflowProblems(bad)
  assert.ok(problems.some((problem) => problem.includes('env.ROOT')), problems.join('\n'))
  assert.ok(problems.some((problem) => problem.includes('jobs.build.env.HOME')), problems.join('\n'))
})

test('workflowProblems rejects invalid YAML and jobs without steps', () => {
  assert.ok(workflowProblems('name: [unclosed').length > 0)
  const noSteps = 'name: Bad\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n'
  assert.ok(workflowProblems(noSteps).some((problem) => problem.includes('no steps')))
})

test('release workflow publishes the tag notes as the Release body', () => {
  const text = readFileSync(join(WORKFLOWS, 'release.yml'), 'utf8')
  assert.match(text, /git tag -l --format='%\(contents\)'/u)
  assert.match(text, /verify-release-notes\.mjs/u)
  assert.match(text, /body_path: release-notes\.md/u)
  assert.doesNotMatch(text, /generate_release_notes: true/u)
})

test('CI gate bootstraps the profile before the platform preflight', () => {
  const text = readFileSync(join(WORKFLOWS, 'ci.yml'), 'utf8')
  const setup = text.indexOf('node scripts/setup.mjs --profile application-harness --no-build')
  const gate = text.indexOf('node scripts/gate.mjs')
  assert.ok(setup >= 0, 'CI gate must bootstrap the application-harness profile')
  assert.ok(gate > setup, 'the profile must exist before the gate runs the platform preflight')
})
