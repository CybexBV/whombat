#!/usr/bin/env node
/**
 * Publishes the JSON report written by `scripts/home/check-client-state.mts` as a GitHub Check Run
 * whose `output.title` and `output.summary` begin with the measured violation count (target: 0).
 */
import { appendFileSync, readFileSync } from 'node:fs';

const reportPath = process.argv[2];
if (!reportPath) {
  console.error('Usage: node scripts/home/publish-check-run.mjs <report.json>');
  process.exit(2);
}

const report = JSON.parse(readFileSync(reportPath, 'utf8'));
const violations = Number(report.violations);
if (!Number.isInteger(violations) || violations < 0) {
  console.error(`Invalid violations count in ${reportPath}: ${String(report.violations)}`);
  process.exit(2);
}

const stepSummary = process.env.GITHUB_STEP_SUMMARY;
if (stepSummary && typeof report.summary === 'string') {
  appendFileSync(stepSummary, `${report.summary}\n`);
}

const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const headSha = process.env.HEAD_SHA;
const canWriteChecks = process.env.CAN_WRITE_CHECKS === 'true';

if (token && repo && headSha && canWriteChecks) {
  const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const payload = {
    name: report.checkName,
    head_sha: headSha,
    status: 'completed',
    conclusion: violations === 0 ? 'success' : 'failure',
    output: {
      title: `${violations} unmarked stale readings or conflicting confirmed states`,
      summary: report.summary,
    },
  };
  const response = await fetch(`${apiBase}/repos/${repo}/check-runs`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.error(`Failed to publish check run (${response.status}): ${body}`);
    process.exit(1);
  }
}

if (violations > 0) {
  process.exit(1);
}
