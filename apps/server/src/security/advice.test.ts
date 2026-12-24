import { parseMessage } from '@whombat/core/text';
import { expect, it } from 'vitest';
import type { SecurityFindingRow } from '../db/schema/index';
import { fixWords, importanceOf, plainSentence, securityMessage, updateAdvice } from './advice';

const finding = {
  key: 'grafana',
  name: 'Grafana',
  severity: 'high',
  exploited: false,
  urgent: true,
  verdict: 'affects',
  fixed: '4.0',
  why: 'A visitor could read private dashboards.',
  advisories: [{ id: 'CVE-2026-1234', score: 8, exploited: false }],
  targets: [
    {
      thing: 'server:one',
      name: 'dash on One',
      how: 'container',
      container: 'docker:dash',
      installed: '3.9',
    },
  ],
} as SecurityFindingRow;

it('rates the effect here separately from the public score', () => {
  expect(importanceOf({ severity: 'critical', exploited: false, urgent: true })).toBe('extra high');
  expect(importanceOf({ severity: 'critical', exploited: false, urgent: false, verdict: 'unsure' })).toBe(
    'high',
  );
  expect(importanceOf({ severity: 'high', exploited: false })).toBe('high');
  expect(importanceOf({ severity: 'medium', exploited: false })).toBe('medium');
  expect(importanceOf({ severity: 'unknown', exploited: false })).toBe('medium');
  expect(importanceOf({ severity: 'low', exploited: false })).toBe('low');
  expect(importanceOf({ severity: 'low', exploited: true })).toBe('extra high');
  expect(importanceOf({ severity: 'critical', exploited: true, verdict: 'not_affected' })).toBe('low');
});

it('keeps the risk and public sources beside each update in a combined plan', () => {
  const also = {
    ...finding,
    name: 'openssl',
    severity: 'medium' as const,
    urgent: false,
    why: 'Someone could read the data.',
    advisories: [{ id: 'DSA-1234-1', score: null, exploited: false }],
  };
  const text = securityMessage([finding], [also], 'Two updates matter here.', 'en');
  expect(text).toMatch(
    /High · Grafana[\s\S]*dashboards[\s\S]*CVE-2026-1234[\s\S]*Medium · openssl[\s\S]*read the data/,
  );
  expect(text).toContain('https://security-tracker.debian.org/tracker/DSA-1234-1');
  expect(JSON.stringify(parseMessage(text))).toContain(
    '"href":"https://www.cve.org/CVERecord?id=CVE-2026-1234"',
  );
});

it('uses Dutch, limits long lists and keeps links from a device or the assistant out', () => {
  const f = {
    ...finding,
    exploited: true,
    name: 'Grafana [x](https://example.com)',
    advisories: [
      'CVE-2026-1234',
      'CVE-2026-1235',
      'CVE-2026-1236',
      'CVE-2026-1237',
      'CVE-2026-1238](https://example.com)',
    ].map((id) => ({ id, score: 8, exploited: true })),
  };
  const text = securityMessage(
    [f],
    [],
    plainSentence('Een gast kan meekijken. https://example.com', 240),
    'nl',
  );
  expect(text).toContain('Extra hoog');
  expect(text).toContain('Aanvallers');
  expect(text).toContain('en nog 1');
  expect(text).not.toContain('example.com');
  expect(text.match(/https:/g)).toHaveLength(3);
});

it('ties an approval to the selected server and app or package, without inventing CVEs', () => {
  const rows = [finding];
  const ask = (server: string, app: string) => updateAdvice(rows, server, 'container', [app], false, 'en');
  expect(ask('one', 'docker:dash')).toContain('CVE-2026-1234');
  expect(ask('two', 'docker:dash')).not.toContain('Grafana');
  expect(ask('one', 'docker:other')).toContain('Low');
  expect(ask('one', 'docker:other')).not.toContain('https:');
  const pkg = {
    ...finding,
    targets: [{ thing: 'server:one', name: 'One', how: 'package' as const, packages: ['grafana'] }],
  };
  expect(updateAdvice([pkg], 'one', 'package', ['grafana'], false, 'en')).toContain('dashboards');
  expect(updateAdvice([pkg], 'one', 'package', ['unrelated'], true, 'nl')).toContain('Geen bevestigde CVE');
  expect(updateAdvice([pkg], 'one', 'package', [], false, 'en')).not.toContain('Grafana');
  expect(
    updateAdvice([{ ...pkg, ignoredAt: new Date() }], 'one', 'package', ['grafana'], false, 'en'),
  ).not.toContain('Grafana');
});

it('keeps distribution revisions intact in a container update and the Security page', () => {
  const installed = '152.0.7977.82-1~deb12u1';
  const fixed = '156.0.8078.159-1~deb12u1';
  const f = {
    ...finding,
    name: 'chromium',
    fixed,
    targets: finding.targets.map((t) => ({ ...t, installed, packages: ['chromium'] })),
  };
  const text = securityMessage([f], [], 'A page could run code in the browser.', 'en');
  for (const version of [installed, fixed]) {
    expect(text).toContain(version);
    expect(JSON.stringify(parseMessage(text))).toContain(version);
  }
  expect(fixWords(f, 'nl')).toContain(fixed);
  expect(fixWords({ ...f, fixed: '1.0 [here](https://example.com)' }, 'en')).not.toContain('example.com');
});
