#!/usr/bin/env node
/**
 * Publishes the JSON report written by `scripts/perf/check-coverage.ts` as a GitHub Check Run
 * whose `output.title` and `output.summary` begin with the measured coverage percentage (target: 100%).
 */
import { appendFileSync, readFileSync } from 'node:fs';

const reportPath = process.argv[2];
if (!reportPath) {
  console.error('Usage: node scripts/perf/publish-check-run.mjs <report.json>');
  process.exit(2);
}

const report = JSON.parse(readFileSync(reportPath, 'utf8'));
const percentage = Number(report.percentage);
if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
  console.error(`Invalid percentage in ${reportPath}: ${String(report.percentage)}`);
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

const passed = report.overallPassed !== false && percentage >= 100;

if (token && repo && headSha && canWriteChecks) {
  const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const payload = {
    name: report.checkName,
    head_sha: headSha,
    status: 'completed',
    conclusion: passed ? 'success' : 'failure',
    output: {
      title: `${percentage}% (${report.coveredPaths}/${report.totalPaths} selected critical paths verified)`,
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

if (!passed) {
  process.exit(1);
}
