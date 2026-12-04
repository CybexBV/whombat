import { describe, expect, it } from 'vitest';
import type { AutomationHouseState } from '../domain/automation-house.js';
import { HOUSE_PLACEMENT_REASONS } from '../house/automations/placement.js';
import { houseAutomationWhere, houseAutomationWords } from './house-views.js';

const house = (over: Partial<AutomationHouseState> = {}): AutomationHouseState => ({
  owner: 'house',
  targetRunner: 'house',
  placementReasons: ['all_native'],
  state: 'running_in_house',
  revision: 3,
  houseAckRevision: 3,
  pendingSince: null,
  ...over,
});

describe('houseAutomationWhere', () => {
  it('says a settled one runs in the house, and why, with only the place on its row', () => {
    const where = houseAutomationWhere(house());
    expect(where.place).toBe('In the house');
    expect(where.state).toBeNull();
    expect(where.reason).toContain('restarts');
    expect(where.row).toEqual(['In the house']);
  });

  it('says one in Whombat runs there', () => {
    const where = houseAutomationWhere(
      house({
        owner: 'server',
        targetRunner: 'server',
        state: 'running_in_server',
        placementReasons: ['uses_bridge'],
      }),
    );
    expect(where.place).toBe('In Whombat');
    expect(where.reason).toContain('Home Assistant');
    expect(where.row).toEqual(['In Whombat']);
  });

  it('names the side it is leaving while it moves, and the move on its row', () => {
    const toHouse = houseAutomationWhere(
      house({ owner: 'server', state: 'moving_to_house', pendingSince: '2026-09-23T09:00:00.000Z' }),
    );
    expect(toHouse.place).toBe('In Whombat');
    expect(toHouse.state).toBe('Moving to the house…');
    expect(toHouse.row).toEqual(['In Whombat', 'Moving to the house…']);

    const toServer = houseAutomationWhere(
      house({
        owner: 'house',
        targetRunner: 'server',
        state: 'moving_to_server',
        placementReasons: ['needs_mail'],
      }),
    );
    expect(toServer.row).toEqual(['In the house', 'Moving to Whombat…']);
    // With no owner known yet, the side it moves away from.
    expect(houseAutomationWhere(house({ owner: null, state: 'moving_to_server' })).place).toBe(
      'In the house',
    );
  });

  it('says it is turning off where it still runs', () => {
    const where = houseAutomationWhere(house({ state: 'turning_off' }));
    expect(where.row).toEqual(['In the house', 'Turning off…']);
  });

  it('adds nothing to the row of one that is off or a draft, while its page still says where it would run', () => {
    for (const state of ['off', 'draft'] as const) {
      const where = houseAutomationWhere(
        house({ owner: null, targetRunner: 'server', state, placementReasons: [] }),
      );
      expect(where.row).toEqual([]);
      expect(where.place).toBe('In Whombat');
      expect(where.state).toBeNull();
      expect(where.reason).toBeNull();
    }
  });

  it('names the assistant in the reason, or says “the assistant”', () => {
    const asks = house({
      owner: 'server',
      targetRunner: 'server',
      state: 'running_in_server',
      placementReasons: ['needs_dusty'],
    });
    expect(houseAutomationWhere(asks, null, 'Dusty').reason).toContain('Dusty');
    expect(houseAutomationWhere(asks).reason).toContain('the assistant');
  });

  it('skips a reason this version doesn’t know and reads the next', () => {
    const where = houseAutomationWhere(house({ placementReasons: ['uses_teleporter', 'needs_approval'] }));
    expect(where.reason).toContain('asks you first');
    expect(houseAutomationWhere(house({ placementReasons: ['uses_teleporter'] })).reason).toBeNull();
  });

  it('has words for every placement reason, in English and Dutch', () => {
    for (const code of HOUSE_PLACEMENT_REASONS) {
      const one = house({ placementReasons: [code] });
      const en = houseAutomationWhere(one, 'en-GB', 'Dusty').reason;
      const nl = houseAutomationWhere(one, 'nl-NL', 'Dusty').reason;
      expect(en, code).toBeTruthy();
      expect(nl, code).toBeTruthy();
      expect(nl, code).not.toBe(en);
    }
  });

  it('says it waits for the house until the house has its newest revision', () => {
    const waiting = houseAutomationWhere(house({ revision: 4, houseAckRevision: 3 }));
    expect(waiting.row).toEqual(['In the house', 'Waiting for the house…']);
    expect(houseAutomationWhere(house({ revision: 1, houseAckRevision: null }), 'nl-NL').state).toBe(
      'Wacht op het huis…',
    );
    expect(houseAutomationWhere(house({ revision: 4, houseAckRevision: 4 })).state).toBeNull();
  });

  it('speaks Dutch', () => {
    const where = houseAutomationWhere(
      house({ state: 'moving_to_server', placementReasons: ['needs_dusty'] }),
      'nl-NL',
      'Dusty',
    );
    expect(where.row).toEqual(['In het huis', 'Gaat naar Whombat…']);
    expect(where.reason).toContain('Dusty');
    expect(houseAutomationWords('nl-NL').watchTitle).not.toBe(houseAutomationWords().watchTitle);
  });
});
