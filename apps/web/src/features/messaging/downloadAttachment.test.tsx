import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Attachment } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { liveT } from '../../i18n/live';
import { AttachmentSourceProvider } from './attachmentSource';
import { useDownloadAttachment } from './MessageAttachments';

// Not an attachment's address: the session's save refuses it, as it would a download that broke off.
const notes = {
  id: 'att_notes',
  name: 'notes.txt',
  contentType: 'text/plain',
  size: 10,
  url: 'https://example.com/notes.txt',
  kind: 'file',
} as Attachment;

function DownloadButton() {
  const download = useDownloadAttachment();
  return (
    <button type="button" onClick={() => download(notes)}>
      go
    </button>
  );
}

describe('downloading a file from the Whombat', () => {
  it('says so when the download fails', async () => {
    render(
      <ToastProvider>
        <AttachmentSourceProvider value={{ mode: 'session', session: {} as never, resources: {} as never }}>
          <DownloadButton />
        </AttachmentSourceProvider>
      </ToastProvider>,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'go' }));
    expect((await screen.findByRole('status')).textContent).toBe(
      liveT('messages.downloadFailed', { name: 'notes.txt' }),
    );
  });
});
