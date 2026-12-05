/**
 * The notice at the top of the Inbox when two of the person's Whombats' agents share a name: only the owner sees it,
 * “Pick a name” opens Settings → the agent, and “Keep both” remembers the name so the notice goes away.
 */
import type { KnownAgentOf } from '@whombat/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { AgentNameClash } from './AgentNameClash';

const world = vi.hoisted(() => ({
  owner: true,
  agentName: 'Dusty' as string | null,
  boxes: [] as KnownAgentOf[],
  kept: [] as string[],
  keep: true,
  opened: [] as string[],
}));
vi.mock('../../data/role', () => ({ useIsOwner: () => world.owner }));
vi.mock('../../data/useAgent', () => ({
  useTheAgentHere: () =>
    world.agentName ? { id: 'prn_agent', kind: 'agent', name: world.agentName } : undefined,
}));
vi.mock('../../data/useKnownAgents', () => ({
  useKnownAgents: () => ({
    device: 'wb-home',
    boxes: world.boxes,
    keep: world.keep ? (name: string) => void world.kept.push(name) : null,
  }),
}));
vi.mock('../../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate: (route: string) => void world.opened.push(route) }),
}));

const TITLE = 'Two assistants called Dusty';

describe('Two agents with one name', () => {
  beforeEach(() => {
    Object.assign(world, { owner: true, agentName: 'Dusty', keep: true, kept: [], opened: [] });
    world.boxes = [
      { device: 'wb-home', name: 'Home', assistantName: 'Dusty', assistantLook: 'dusty' },
      { device: 'wb-lab', name: 'Lab', assistantName: 'Dusty', assistantLook: 'penny' },
    ];
  });

  it('asks the owner, and Pick a name opens Settings → the agent', async () => {
    const screen = await renderOnPhone(<AgentNameClash />);
    expect(screen.texts()).toContain(TITLE);
    expect(screen.texts().some((t) => t.startsWith('Lab has a Dusty too.'))).toBe(true);
    await screen
      .buttons()
      .find((b) => b.label === 'Pick a name')
      ?.press();
    expect(world.opened).toEqual(['SettingsAgent']);
    await screen.unmount();
  });

  it('Keep both remembers the name and the notice goes away', async () => {
    const screen = await renderOnPhone(<AgentNameClash />);
    await screen
      .buttons()
      .find((b) => b.label === 'Keep both')
      ?.press();
    expect(world.kept).toEqual(['Dusty']);
    expect(screen.texts()).not.toContain(TITLE);
    await screen.unmount();
  });

  it('asks nothing of a member, nor when the names differ; only Pick a name where the phone can’t remember', async () => {
    world.owner = false;
    const member = await renderOnPhone(<AgentNameClash />);
    expect(member.texts()).not.toContain(TITLE);
    await member.unmount();

    world.owner = true;
    world.boxes = [world.boxes[0] as KnownAgentOf, { device: 'wb-lab', name: 'Lab', assistantName: 'Penny' }];
    const different = await renderOnPhone(<AgentNameClash />);
    expect(different.texts()).not.toContain(TITLE);
    await different.unmount();

    world.boxes = [world.boxes[0] as KnownAgentOf, { device: 'wb-lab', name: 'Lab', assistantName: 'Dusty' }];
    world.keep = false;
    const noKeep = await renderOnPhone(<AgentNameClash />);
    expect(noKeep.texts()).toContain(TITLE);
    expect(noKeep.buttons().map((b) => b.label)).toEqual(['Pick a name']);
    await noKeep.unmount();
  });
});
