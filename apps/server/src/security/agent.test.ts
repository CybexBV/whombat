import { expect, it } from 'vitest';
import { useOpenDataForTests } from '../lib/open-data';
import type { Services } from '../services';
import { lookUp } from './agent';
import { readCveRecord } from './records';
import { useSecurityWatcherForTests } from './watch';

it('distinguishes known unaffected versions from ones it cannot check when asked about one CVE', async () => {
  const services = { config: { NODE_ENV: 'test' } } as unknown as Services;
  const watcher = useSecurityWatcherForTests(services, { offline: true });
  const id = 'CVE-2026-1234';
  const cve = {
    cveMetadata: { cveId: id, state: 'PUBLISHED' },
    containers: {
      cna: {
        affected: [
          {
            vendor: 'Grafana',
            product: 'Grafana',
            versions: [{ version: '0', status: 'affected', lessThan: '4.0' }],
          },
        ],
      },
    },
  };
  useOpenDataForTests(services, async () => ({
    status: 200,
    body: Buffer.from(JSON.stringify(cve)),
    headers: {},
  }));
  watcher.inventories.set('test', {
    services: ['3.9', '4.0', 'latest'].map((version, i) => ({
      id: 's' + i,
      name: 'Sample ' + i,
      version,
      catalogId: 'grafana',
    })),
    servers: [
      {
        id: 'one',
        name: 'test',
        platform: 'standard',
        osName: 'linux',
        osVersion: '1',
        packages: [],
        waiting: null,
        containers: [{ id: 'demo', name: 'sample', image: 'grafana/grafana:latest' }],
      },
    ],
    places: [],
    unread: [],
  });
  const result = await lookUp(services, 'test', id);
  expect(result.matches).toEqual([expect.stringContaining('3.9')]);
  expect(result.safe).toEqual([expect.stringContaining('4.0')]);
  expect(result.unverified).toEqual([
    expect.stringContaining('sample on test'),
    expect.stringContaining('latest'),
  ]);
  expect(result.url).toBe('https://www.cve.org/CVERecord?id=CVE-2026-1234');
  expect(result.importance).toBe('medium');

  const cached = readCveRecord(cve);
  if (cached) watcher.store.put(cached, new Date());
  cve.cveMetadata.state = 'REJECTED';
  await expect(lookUp(services, 'test', id)).rejects.toThrow(id);
});
