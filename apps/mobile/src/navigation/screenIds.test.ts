import { StackRouter } from '@react-navigation/routers';
import { describe, expect, it } from 'vitest';
import { SCREEN_IDS } from './routes';

const options = {
  routeNames: ['Tabs', 'Thread', 'Conversation', 'Approval', 'NeedsYouItem', 'Infrastructure'],
  routeParamList: {},
  routeGetIdList: SCREEN_IDS as never,
};

const router = StackRouter({});

function open(state: ReturnType<typeof router.getInitialState>, name: string, params: object) {
  return router.getStateForAction(
    state,
    { type: 'NAVIGATE', payload: { name, params } },
    options,
  ) as typeof state;
}

const shown = (state: { routes: { name: string; params?: object }[] }) =>
  state.routes.map((r) => [r.name, r.params ?? null]);

describe('a thread or conversation opened from another', () => {
  it('is a screen of its own, not the first one with new params', () => {
    let state = router.getInitialState(options);
    state = open(state, 'Thread', { messageId: 'msg_a' });
    const first = state.routes[1]?.key;
    state = open(state, 'Thread', { messageId: 'msg_b' });
    expect(shown(state)).toEqual([
      ['Tabs', null],
      ['Thread', { messageId: 'msg_a' }],
      ['Thread', { messageId: 'msg_b' }],
    ]);
    expect(state.routes[1]?.key).toBe(first);
  });

  it('keeps one screen when the same thread opens at a reply', () => {
    let state = router.getInitialState(options);
    state = open(state, 'Thread', { messageId: 'msg_a' });
    state = open(state, 'Thread', { messageId: 'msg_a', anchor: 'msg_r' });
    expect(shown(state)).toEqual([
      ['Tabs', null],
      ['Thread', { messageId: 'msg_a', anchor: 'msg_r' }],
    ]);
  });

  it('does the same for conversations, by id or by pull request, and for approvals', () => {
    let state = router.getInitialState(options);
    state = open(state, 'Conversation', { conversationId: 'cnv_a' });
    state = open(state, 'Conversation', { conversationId: 'cnv_b' });
    state = open(state, 'Conversation', { prNumber: 7 });
    expect(state.routes.map((r) => r.name)).toEqual(['Tabs', 'Conversation', 'Conversation', 'Conversation']);
    let approvals = router.getInitialState(options);
    approvals = open(approvals, 'Approval', { number: 12 });
    approvals = open(approvals, 'Approval', { number: 13 });
    expect(shown(approvals).slice(1)).toEqual([
      ['Approval', { number: 12 }],
      ['Approval', { number: 13 }],
    ]);
  });

  it('gives another Needs you item a page of its own', () => {
    let state = router.getInitialState(options);
    state = open(state, 'NeedsYouItem', { itemId: 'a' });
    state = open(state, 'NeedsYouItem', { itemId: 'b' });
    expect(shown(state).slice(1)).toEqual([
      ['NeedsYouItem', { itemId: 'a' }],
      ['NeedsYouItem', { itemId: 'b' }],
    ]);
  });

  it('keeps the directory and one page per map item, even when following links in a circle', () => {
    let state = router.getInitialState(options);
    state = open(state, 'Infrastructure', {});
    state = open(state, 'Infrastructure', { node: 'server:pve-02' });
    const page = state.routes.at(-1)?.key;
    state = open(state, 'Infrastructure', { node: 'connection:con_unifi' });
    state = open(state, 'Infrastructure', { node: 'server:pve-02' });
    expect(state.routes.at(-1)?.key).toBe(page);
    expect(shown(state).slice(1)).toEqual([
      ['Infrastructure', {}],
      ['Infrastructure', { node: 'connection:con_unifi' }],
      ['Infrastructure', { node: 'server:pve-02' }],
    ]);
  });
});
