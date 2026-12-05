import { describe, expect, it } from 'vitest';
import { DiscoveredService, HideFoundServiceBody } from './connections.js';

const found = {
  catalogId: 'proxmox',
  url: 'https://10.100.0.240:8006',
  host: '10.100.0.240',
  version: '9.2.11',
  certificate: null,
  connectionIds: [],
};

describe('hiding a found service (CT-316)', () => {
  it('reads an older runtime’s found service as not hidden', () => {
    expect(DiscoveredService.parse(found).hidden).toBe(false);
    expect(DiscoveredService.parse({ ...found, hidden: true }).hidden).toBe(true);
  });

  it('hides by default and shows again with hidden: false', () => {
    expect(HideFoundServiceBody.parse({ catalogId: 'proxmox', url: found.url })).toEqual({
      catalogId: 'proxmox',
      url: found.url,
      hidden: true,
    });
    expect(HideFoundServiceBody.parse({ catalogId: 'proxmox', url: found.url, hidden: false }).hidden).toBe(
      false,
    );
  });
});
