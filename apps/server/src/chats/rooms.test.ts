import { codeProjectRoomKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  chatRoomOf,
  FEEDBACK_ROOM_KEY,
  projectChatKeyOf,
  readsRoomWindow,
  threadedByKey,
  threadedRoom,
} from './rooms';

const person = { id: 'prn_owner' };
const other = { id: 'prn_other' };

describe('readsRoomWindow', () => {
  it('allows regular person turns in non-threaded rooms and blocks threaded, quiet, or outsider turns', () => {
    const flatRoom = { kind: 'branch' as const, taskKey: null, dmAgentId: null, dmPersonId: null };
    const flatTaskDm = {
      kind: 'dm' as const,
      taskKey: 'task-1',
      dmAgentId: 'prn_agent',
      dmPersonId: person.id,
    };
    const chatRoom = { kind: 'dm' as const, taskKey: null, dmAgentId: 'prn_agent', dmPersonId: person.id };
    const feedbackRoom = {
      kind: 'dm' as const,
      taskKey: FEEDBACK_ROOM_KEY,
      dmAgentId: 'prn_agent',
      dmPersonId: person.id,
    };
    const channel = { kind: 'channel' as const, taskKey: null, dmAgentId: null, dmPersonId: null };

    expect(readsRoomWindow(flatRoom, person, 'message')).toBe(true);
    expect(readsRoomWindow(flatTaskDm, person, 'message')).toBe(true);
    expect(readsRoomWindow(flatTaskDm, other, 'message')).toBe(false);
    expect(readsRoomWindow(flatRoom, null, 'message')).toBe(false);
    expect(readsRoomWindow(flatRoom, person, 'ahead')).toBe(false);
    expect(readsRoomWindow(chatRoom, person, 'message')).toBe(false);
    expect(readsRoomWindow(feedbackRoom, person, 'message')).toBe(false);
    expect(readsRoomWindow(channel, person, 'message')).toBe(false);
  });
});

describe('a project chat', () => {
  const projectChat = {
    kind: 'dm' as const,
    taskKey: codeProjectRoomKey('cdp_whombat'),
    dmAgentId: 'prn_agent',
    dmPersonId: person.id,
  };

  it('is known by its key, and is no room of Chat’s and opens no threads: nothing is posted there', () => {
    expect(projectChatKeyOf(projectChat)).toBe('cdp_whombat');
    expect(threadedRoom(projectChat)).toBe(false);
    expect(threadedByKey(projectChat)).toBe(false);
    expect(chatRoomOf(projectChat)).toBeNull();
  });

  it('is only a code project’s key on a chat', () => {
    expect(projectChatKeyOf({ ...projectChat, taskKey: 'code-project:nope' })).toBeNull();
    expect(projectChatKeyOf({ kind: 'channel', taskKey: projectChat.taskKey })).toBeNull();
  });
});
