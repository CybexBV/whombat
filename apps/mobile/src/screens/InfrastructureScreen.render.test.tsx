/** The phone's map, the links out of it and the evidence behind the owner's recurring problems. */
import { infrastructureText } from '@whombat/client';
import type { InfrastructureView } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { RoleContext } from '../data/role';
import { CHAT_ROOTS } from '../fixtures/chatChannel';
import { renderOnPhone } from '../test/render';
import { InfrastructureScreen } from './InfrastructureScreen';
import { NewChatSheet } from './NewChatSheet';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/headers', () => ({
  BackBar: ({ right }: { right?: ReactNode }) => right,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@react-navigation/native', () => ({
  StackActions: { popTo: vi.fn() },
  useNavigationState: () => null,
}));
vi.mock('../navigation/hooks', () => ({ openHref: vi.fn() }));
vi.mock('../all/host', () => ({ useAllOn: () => false }));
vi.mock('../settings/useSettingsFacts', () => ({ useSettingsPagesHere: () => [] }));
vi.mock('../ui/places', () => ({ SHELL_TARGET: 44 }));
vi.mock('./NewChatSheet', () => ({ NewChatSheet: vi.fn(() => null) }));

type Props = ComponentProps<typeof InfrastructureScreen>;

async function draw(params?: Props['route']['params'], { member = false, locale = 'en' } = {}) {
  const navigate = vi.fn();
  const setParams = vi.fn();
  const popTo = vi.fn();
  const navigation = {
    navigate,
    popTo,
    setParams,
    getState: () => undefined,
  } as unknown as Props['navigation'];
  const reads: string[] = [];
  const screen = (
    <InfrastructureScreen route={{ key: 'i', name: 'Infrastructure', params }} navigation={navigation} />
  );
  let unavailable = false;
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      {member ? (
        <RoleContext.Provider value={{ role: 'member', admin: true, access: null }}>
          {screen}
        </RoleContext.Provider>
      ) : (
        screen
      )}
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      open: true,
      locale,
      reply: async (url, response) => {
        if (!url.endsWith('/infrastructure')) return response;
        reads.push(url);
        if (unavailable) return new Response(null, { status: 503 });
        const view: InfrastructureView = await response.json();
        return Response.json({ ...view, partial: true });
      },
    },
  );
  await phone.settle();
  const press = async (label: string) => {
    const target = phone.all('Pressable').find(({ props }) => {
      const name = props.accessibilityLabel;
      return name === label || name?.startsWith(`${label},`);
    });
    expect(target, label).toBeDefined();
    await act(async () => target?.props.onPress({}));
  };
  return {
    ...phone,
    navigate,
    popTo,
    setParams,
    reads,
    press,
    offline: () => {
      unavailable = true;
    },
  };
}

describe('Infrastructure on the phone', () => {
  it('keeps an admin member out even on a direct link', async () => {
    const phone = await draw({ tab: 'problems' }, { member: true });
    expect(phone.reads).toHaveLength(0);
    expect(phone.texts().join(' ')).toMatch(/owner/i);
    await phone.unmount();
  });

  it('filters the directory by use and name, then opens the chosen node or recurring problems', async () => {
    const T = infrastructureText('nl');
    const phone = await draw(undefined, { locale: 'nl' });
    expect(phone.texts()).toContain(T.partial);
    expect(phone.texts()).toContain('blackbox');
    await phone.press(T.inUse);
    expect(phone.texts()).not.toContain('blackbox');
    expect(phone.texts()).toContain('AgentDVR');
    await act(async () => phone.all('TextInput')[0]?.props.onChangeText('plex'));
    expect(phone.texts()).not.toContain('AgentDVR');
    await phone.press('Plex');
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', {
      node: 'connection:con_plex',
    });
    await phone.press(T.recurring);
    expect(phone.setParams).toHaveBeenCalledWith({ tab: 'problems' });
    await phone.unmount();
  });

  it('shows both directions, interrupted streams and the change window, and opens native guest details', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ node: 'server:blackbox/guest/docker%3Aplex' });
    const text = phone.texts().join(' ');
    expect(text).toContain(T.evidence.mount);
    expect(text).toContain(T.evidence.connection);
    expect(text).toContain(T.activity({ kind: 'streaming', count: 2, at: '' }));
    expect(text).toContain('02:00–04:00');
    await phone.press('Media');
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', {
      node: 'storage:blackbox/media',
    });
    await phone.press(T.details);
    expect(phone.navigate).toHaveBeenCalledWith('Guest', expect.objectContaining({ guestId: 'docker:plex' }));
    phone.offline();
    await phone.press(T.refresh);
    await phone.settle();
    expect(phone.texts()).toContain(T.stale);
    expect(phone.texts()).toContain('Plex');
    await phone.unmount();
  });

  it('opens the same thread or a new draft and lets the owner unfold the evidence', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ tab: 'problems' });
    expect(phone.texts().join(' ').toLowerCase()).toContain(T.followUp.toLowerCase());
    expect(phone.texts()).not.toContain(T.correlation);
    await phone.press(`${T.showMore}, pve-02`);
    expect(phone.texts()).toContain(T.correlation);
    expect(phone.texts().join(' ').toLowerCase()).toContain(T.fixes.toLowerCase());
    await phone.press(`${T.openThread}, pve-02`);
    expect(phone.navigate).toHaveBeenCalledWith('Thread', { messageId: CHAT_ROOTS.memory, back: T.title });
    await phone.press(`${T.investigate}, Plex`);
    expect(vi.mocked(NewChatSheet).mock.calls.at(-1)?.[0]).toMatchObject({
      visible: true,
      initialText: expect.stringContaining('Plex'),
      subject: { kind: 'connection', id: 'con_plex' },
    });
    await phone.unmount();
  });

  it('lets the owner recover from a link to a removed item without asking about a different one', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ node: 'server:removed' });
    expect(phone.texts()).toContain(T.missing);
    expect(phone.buttons().map((button) => button.label)).not.toContain(T.ask);
    await phone.press(T.map);
    expect(phone.popTo).toHaveBeenCalledWith('Infrastructure', { tab: 'map' });
    await phone.unmount();
  });
});
