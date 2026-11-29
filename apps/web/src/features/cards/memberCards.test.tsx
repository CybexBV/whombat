/**
 * What a member sees on the cards only the owner answers (members-channels.md): the card as it stands, with nothing
 * that opens the owner's pages or acts for them.
 */
import { render, screen } from '@testing-library/react';
import type { DeviceSkillCard as DeviceSkillCardData } from '@whombat/core';
import { PRINCIPALS } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { planAllMarkers } from './cardStates';
import { DeviceSkillCard, initialChoices } from './DeviceSkillCard';
import { PlanCard } from './PlanCard';
import { principalLookup } from './parts';

const principals = principalLookup(PRINCIPALS);

describe('a member’s plan card', () => {
  it('shows the steps without Open plan, its canvas, its work or Go ahead', () => {
    render(<PlanCard plan={planAllMarkers} principals={principals} planHref={null} canvas={false} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(planAllMarkers.steps.length);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /go ahead/i })).toBeNull();
  });
});

const skill: DeviceSkillCardData = {
  kind: 'device_skill',
  proposalId: 'dvp_test' as DeviceSkillCardData['proposalId'],
  name: 'Heat pump',
  model: null,
  readings: [{ key: 'room', label: 'Room', value: '21.0', unit: '°C' }],
  moreReadings: 0,
  actions: [
    {
      key: 'boost',
      label: 'Hot water boost',
      description: 'On or off',
      proposed: { tier: 'ask' },
      valueType: 'boolean',
    },
  ],
  testedAt: '2026-11-30T10:00:00.000Z',
  status: 'proposed',
};

describe('a member’s device skill card', () => {
  const card = (member: boolean) => (
    <DeviceSkillCard
      card={skill}
      choices={initialChoices(skill)}
      onChoice={() => {}}
      member={member}
      onSwitchOn={() => {}}
      onDecline={() => {}}
    />
  );

  it('shows what it reads and may change, but only the owner switches it on', () => {
    const { container, rerender } = render(card(false));
    expect(container.querySelector('[data-device-switch-on]')).not.toBeNull();
    rerender(card(true));
    expect(screen.getAllByText('Hot water boost').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-device-switch-on]')).toBeNull();
    const radios = screen.getAllByRole('radio');
    expect(radios.length).toBeGreaterThan(0);
    for (const radio of radios) expect(radio.matches(':disabled')).toBe(true);
  });
});
