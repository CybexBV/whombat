/** The inventory's words (`@whombat/client/house-inventory`): the source row, counts, statuses and decide choices. */
import type { HouseInventorySummary } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  formatInventoryCounts,
  formatInventoryError,
  formatInventoryIntegrationLine,
  formatInventoryMissing,
  formatInventoryRowLine,
  formatInventoryStatus,
  inventoryDecisionChoices,
  inventoryIntegrationMark,
} from './index';

const counts = (c: Partial<HouseInventorySummary['overall']>) => ({
  moved: 0,
  decided: 0,
  keepInHa: 0,
  drop: 0,
  blocking: 0,
  total: 0,
  ...c,
});

describe('House inventory words', () => {
  it('words the inventory’s own refusals in English and Dutch, and leaves the rest to House', () => {
    for (const code of [
      'admin_token_rejected',
      'admin_token_not_admin',
      'source_unavailable',
      'no_ha_source',
      'invalid_target',
    ]) {
      expect(formatInventoryError(code)).toBeTruthy();
      expect(formatInventoryError(code, 'nl')).toBeTruthy();
      expect(formatInventoryError(code, 'nl')).not.toBe(formatInventoryError(code));
    }
    expect(formatInventoryError('admin_token_not_admin')).toMatch(/administrator/);
    expect(formatInventoryError('admin_token_not_admin', 'nl')).toMatch(/beheerder/);
    expect(formatInventoryError('not_found')).toBeNull();
    expect(formatInventoryError(null)).toBeNull();
  });

  it('words the source row from the summary, or says it wasn’t read', () => {
    const summary = {
      integrations: counts({ total: 1 }),
      devices: counts({ total: 20 }),
    } as HouseInventorySummary;
    expect(formatInventoryRowLine(summary)).toBe('1 integration · 20 devices');
    expect(formatInventoryRowLine(null)).toBe('Not read yet');
    expect(formatInventoryRowLine(null, 'nl')).toBe('Nog niet gelezen');
  });

  it('leaves zero counts out', () => {
    expect(formatInventoryCounts(counts({ moved: 3, blocking: 26 }))).toMatch(/^3 .* · 26 /);
    expect(formatInventoryCounts(counts({}))).toBe('');
  });

  it('joins what an admin token would add with a final “and”', () => {
    const one = formatInventoryMissing(['automation_configs']);
    expect(one).not.toContain(' and ');
    const two = formatInventoryMissing(['automation_configs', 'homekit_filters', 'automation_configs']);
    expect(two.split(' and ')).toHaveLength(2);
    expect(formatInventoryMissing(['automation_configs', 'homekit_filters'], 'nl')).toContain(' en ');
  });

  it('says where a part stands, and when a device follows its integration', () => {
    expect(formatInventoryStatus({ status: 'moved', decision: null })).toBe('Whombat runs it');
    expect(formatInventoryStatus({ status: 'decided', decision: 'keep_in_ha' })).toBe(
      'Stays in Home Assistant',
    );
    expect(formatInventoryStatus({ status: 'blocking', decision: null })).toBe('Still to decide');
    expect(formatInventoryStatus({ status: 'decided', decision: 'drop', decisionInherited: true })).toBe(
      'Left behind, like its integration',
    );
  });

  it('words an integration’s line with its devices and what is wrong with it', () => {
    const line = (over: Partial<Parameters<typeof formatInventoryIntegrationLine>[0]>) =>
      formatInventoryIntegrationLine({
        deviceCount: 2,
        entityCount: 5,
        custom: false,
        disabled: false,
        state: 'loaded',
        ...over,
      });
    expect(line({})).toBe('2 devices');
    expect(line({ deviceCount: 0 })).toBe('5 readings and controls');
    expect(line({ custom: true, state: 'setup_retry' }).split(' · ')).toHaveLength(3);
    expect(line({ disabled: true, state: 'not_loaded' }).split(' · ')).toHaveLength(2);
  });

  it('offers both decisions when undecided, else the other one and deciding later', () => {
    expect(inventoryDecisionChoices(null)).toEqual(['keep_in_ha', 'drop']);
    expect(inventoryDecisionChoices('keep_in_ha')).toEqual(['drop', null]);
    expect(inventoryDecisionChoices('drop')).toEqual(['keep_in_ha', null]);
  });
});

describe('an inventory row’s maker mark', () => {
  const row = (domain: string, more: Partial<Parameters<typeof inventoryIntegrationMark>[0]> = {}) =>
    inventoryIntegrationMark({
      domain,
      nativeIntegration: null,
      serverKind: null,
      zigbee2mqtt: false,
      ...more,
    });

  it('draws the maker’s mark by what covers the integration or Home Assistant’s name for it', () => {
    expect(row('hue')).toBe('hue');
    expect(row('unifiprotect')).toBe('unifi_protect');
    expect(row('victron', { serverKind: 'victron' })).toBe('victron');
    expect(row('zwave_js')).toBe('zwave');
    expect(row('some_bridge', { nativeIntegration: 'shelly' })).toBe('shelly');
  });

  it('draws none where the brand set has no mark of that maker', () => {
    expect(row('miele')).toBeNull();
    expect(row('mqtt', { zigbee2mqtt: true, nativeIntegration: 'zigbee' })).toBeNull();
  });
});
