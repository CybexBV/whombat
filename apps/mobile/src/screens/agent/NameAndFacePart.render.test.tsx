/**
 * Settings → the agent → Name and look on the phone, drawn over the fixture world: the five look tiles, a pick that
 * saves at once with `agent.update {look}`, the name ideas that skip what the person's other Whombats' agents are
 * called, and the quiet line when the typed name is another Whombat's agent's.
 */
import type { KnownAgentOf } from '@whombat/client';
import { useAgent } from '@whombat/client/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactTestInstance } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { renderOnPhone } from '../../test/render';
import { NameAndFacePart } from './NameAndFacePart';

// The person's other Whombats, as the phone's registry would know them; the navigator isn't there in a test.
const known = vi.hoisted(() => ({ boxes: [] as KnownAgentOf[] }));
vi.mock('../../data/useKnownAgents', () => ({
  useKnownAgents: () => ({ device: 'wb-here', boxes: known.boxes, keep: null }),
}));
vi.mock('../../navigation/hooks', () => ({
  useAppNavigation: () => ({ addListener: () => () => {}, dispatch: () => {}, goBack: () => {} }),
}));
vi.mock('react-native-svg', async () => {
  const { createElement } = await import('react');
  const shape = (name: string) => (props: object) => createElement(name, props);
  return { default: shape('Svg'), Path: shape('Path') };
});

function Part() {
  const query = useAgent({ params: { burrow: FIXTURE_BURROW } });
  return query.data ? (
    <NameAndFacePart profile={query.data} refetch={() => {}} onDirtyChange={() => {}} />
  ) : null;
}

async function drawPart(onRequest?: (url: string, init?: RequestInit) => void) {
  const screen = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <Part />
    </BurrowProvider>,
    { inner: createFixtureFetch(), ...(onRequest ? { onRequest } : {}) },
  );
  await screen.settle();
  await screen.settle();
  return screen;
}

const tilesOf = (all: (type: string) => ReactTestInstance[]) =>
  all('Pressable').filter((node) => String(node.props.testID ?? '').startsWith('agent-look-'));

const press = async (node: ReactTestInstance | undefined) => {
  await act(async () => {
    node?.props.onPress?.({});
  });
};

describe('Name and look', () => {
  beforeEach(() => {
    known.boxes = [
      { device: 'wb-here', name: 'Office', assistantName: 'Old', assistantLook: 'dusty' },
      { device: 'wb-home', name: 'Home', assistantName: 'Penny', assistantLook: 'penny' },
    ];
  });

  it('offers the five looks, says which another Whombat has, and saves a pick at once', async () => {
    const sent: unknown[] = [];
    const screen = await drawPart((_url, init) => {
      if (typeof init?.body === 'string' && init.body.includes('"look"')) sent.push(JSON.parse(init.body));
    });
    const tiles = tilesOf(screen.all);
    expect(tiles.map((t) => t.props.accessibilityLabel)).toEqual([
      'Dusty',
      'Penny. On Home',
      'Clover',
      'Bram',
      'Romy',
    ]);
    expect(tiles.every((t) => t.props.accessibilityRole === 'radio')).toBe(true);
    // The fixture world's agent is Dusty until someone picks another.
    expect(tiles.map((t) => t.props.accessibilityState.checked)).toEqual([true, false, false, false, false]);

    await press(tiles[3]);
    await screen.settle();
    expect(JSON.stringify(sent)).toContain('"look":"bram"');
    expect(screen.texts().some((t) => t.endsWith('has a new look.'))).toBe(true);
    expect(tilesOf(screen.all).map((t) => t.props.accessibilityState.checked)).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
    await screen.unmount();
  });

  it('suggests names none of the other Whombats’ agents has, and a tap only fills the field', async () => {
    const screen = await drawPart();
    const ideas = screen.buttons().filter((b) => b.label && !b.label.includes('.') && b.label !== 'Save');
    const names = ideas.map((b) => b.label);
    expect(names.length).toBeGreaterThan(0);
    // Home's agent is Penny: never suggested.
    expect(names).not.toContain('Penny');
    const field = screen.all('TextInput')[0];
    const before = field?.props.value;
    await ideas[0]?.press();
    expect(screen.all('TextInput')[0]?.props.value).toBe(names[0]);
    expect(names[0]).not.toBe(before);
    await screen.unmount();
  });

  it('says quietly when the typed name is another Whombat’s agent’s, and Save still works', async () => {
    const screen = await drawPart();
    const field = screen.all('TextInput')[0];
    await act(async () => {
      field?.props.onChangeText('Penny');
    });
    expect(screen.texts()).toContain('Home already has a Penny.');
    expect(screen.buttons().find((b) => b.label === 'Save')?.disabled).toBe(false);
    await screen.unmount();
  });
});
