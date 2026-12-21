/** Profile's Edit changes your name alone, so the title you keep on the web stays as it is. */
import type { Person } from '@whombat/core';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { ProfileRow } from './ProfileRow';

vi.mock('./photo', () => ({ pickPhoto: vi.fn(async () => null) }));

const me = {
  id: 'per_example',
  name: 'Sam Rivera',
  title: 'Head of operations',
  email: 'sam@example.com',
  initials: 'SR',
  tone: 'blue',
} as unknown as Person;

it('opens on Edit and saves the name without the title', async () => {
  const sent: unknown[] = [];
  const phone = await renderOnPhone(<ProfileRow me={me} demo={false} />, {
    onRequest: (url, init) => {
      if (url.includes('/me/profile')) sent.push(JSON.parse(String(init?.body)));
    },
  });
  expect(phone.all('TextInput')).toHaveLength(0);
  expect(phone.texts().join(' ')).toContain('Head of operations');
  await phone
    .buttons()
    .find((b) => b.label === 'Edit profile')
    ?.press();
  const field = phone.all('TextInput')[0];
  await act(async () => field?.props.onChangeText('Sam R.'));
  await phone
    .buttons()
    .find((b) => b.label === 'Save')
    ?.press();
  await phone.settle();
  expect(sent).toEqual([{ name: 'Sam R.' }]);
});
