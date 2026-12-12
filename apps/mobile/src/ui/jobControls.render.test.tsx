import { JOB_WORDS } from '@whombat/client';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { QueuePart } from './jobControls';

vi.mock('../navigation/hooks', () => ({ useOpenUrl: () => vi.fn() }));

it('opens a multiline phone field with the queued message, keeping the draft through a preview refresh', async () => {
  const text = 'Check both themes.\n    Include the phone.';
  const queue = (preview: string) => (
    <QueuePart
      slug="burrow-hq"
      conversationId="cnv_chat"
      handoffId="job"
      items={[{ id: 'queued', text: preview, at: null }]}
    />
  );
  const phone = await renderOnPhone(queue('Check both themes…'), {
    reply: (url, answer) =>
      url.endsWith('/handoffs/job/queue/queued')
        ? Response.json({ queuedRunId: 'queued', text, revision: 'revision' })
        : answer,
  });
  try {
    await phone
      .buttons()
      .find((button) => button.label === JOB_WORDS.queue.edit)
      ?.press();
    await phone.settle();
    const field = phone.all('TextInput')[0];
    expect(field?.props).toMatchObject({ multiline: true, value: text });
    const draft = text.replace('both', 'all');
    await act(async () => field?.props.onChangeText(draft));
    await phone.rerender(queue('New preview'));
    expect(phone.all('TextInput')[0]?.props.value).toBe(draft);
  } finally {
    await phone.unmount();
  }
});
