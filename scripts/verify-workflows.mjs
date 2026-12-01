#!/usr/bin/env node
/**
 * Parse the repository's GitHub workflows and reject the context mistakes
 * GitHub only reports after a push.
 *
 * The `runner` context is unavailable in workflow-level and job-level `env`;
 * using it there invalidates the whole workflow (a run with zero jobs). Steps
 * may use it. This check runs in `pnpm run test:scripts` so a release workflow
 * cannot be merged with that class of error again.
 *
 * Usage:
 *   node scripts/verify-workflows.mjs
 * @module scripts/verify-workflows
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOWS = join(ROOT, '.github', 'workflows')
const RUNNER_CONTEXT = /\$\{\{\s*runner\./u

/** Problems with one workflow document, or an empty list. */
export function workflowProblems(text) {
  let document
  try {
    document = load(text)
  } catch (error) {
    return [`workflow does not parse: ${error.message}`]
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    return ['workflow is not a mapping']
  }
  const problems = []
  if (typeof document.name !== 'string' || document.name.trim() === '') problems.push('workflow has no name')
  if (document.on === undefined) problems.push('workflow has no on trigger')
  if (document.jobs === null || typeof document.jobs !== 'object' || Array.isArray(document.jobs)
    || Object.keys(document.jobs).length === 0) {
    problems.push('workflow has no jobs')
  }
  const checkEnv = (env, where) => {
    if (env === undefined) return
    if (env === null || typeof env !== 'object' || Array.isArray(env)) {
      problems.push(`${where} is not a mapping`)
      return
    }
    for (const [key, value] of Object.entries(env)) {
      if (typeof value === 'string' && RUNNER_CONTEXT.test(value)) problems.push(`${where}.${key} uses the runner context`)
    }
  }
  checkEnv(document.env, 'env')
  for (const [id, job] of Object.entries(document.jobs ?? {})) {
    if (job === null || typeof job !== 'object' || Array.isArray(job)) {
      problems.push(`jobs.${id} is not a mapping`)
      continue
    }
    checkEnv(job.env, `jobs.${id}.env`)
    if (typeof job.uses === 'string') continue
    if (job['runs-on'] === undefined) problems.push(`jobs.${id} has no runs-on`)
    if (!Array.isArray(job.steps) || job.steps.length === 0) problems.push(`jobs.${id} has no steps`)
  }
  return problems
}

function main() {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/u.test(file)).sort()
  let failures = 0
  for (const file of files) {
    const problems = workflowProblems(readFileSync(join(WORKFLOWS, file), 'utf8'))
    if (problems.length === 0) continue
    failures += 1
    process.stderr.write(`verify-workflows: FAIL — ${file}\n`)
    for (const problem of problems) process.stderr.write(`  - ${problem}\n`)
  }
  if (failures > 0) process.exit(1)
  process.stdout.write(`verify-workflows: ${String(files.length)} workflow(s) OK\n`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
