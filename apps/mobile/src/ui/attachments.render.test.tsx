import type { ApplianceSession } from '@whombat/client/session';
import type { Attachment } from '@whombat/core/domain';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { createInViewStore } from '../lib/inView';
import { renderOnPhone } from '../test/render';
import { AttachmentImage, type FileAccess } from './attachments';
import { InViewStoreContext, RowIdContext } from './inView';

const fetched = vi.hoisted(() => vi.fn(async () => 'file:///cache/screen.png'));
vi.mock('expo-sharing', () => ({ isAvailableAsync: async () => false, shareAsync: async () => {} }));
// The native views a picture's full screen and the previews use, which this test doesn't open.
vi.mock('./htmlPreview', () => ({ DiagramPreview: () => null, HtmlPreviewCard: () => null }));
vi.mock('./pageSetViewer', () => ({ PageSetViewer: () => null }));
vi.mock('./zoomView', () => ({ ZoomView: () => null }));
vi.mock('../managed/files', async (original) => ({
  ...(await original<typeof import('../managed/files')>()),
  resourceToCacheFile: fetched,
}));

const PICTURE = {
  id: 'att_screen',
  name: 'screen.png',
  contentType: 'image/png',
  size: 200_000,
  url: '/api/v1/burrows/home/attachments/att_screen',
  kind: 'image',
  width: 1440,
  height: 900,
  thumbnailUrl: null,
} as Attachment;
const ACCESS: FileAccess = { kind: 'session', session: {} as ApplianceSession, scope: 'test' };

describe('a picture in a chat row', () => {
  it('is fetched once its row comes near the screen, and kept when it leaves', async () => {
    // The list keeps every row drawn: a thread of pictures must not fetch them all when it opens.
    const rows = createInViewStore();
    const view = await renderOnPhone(
      <InViewStoreContext.Provider value={rows}>
        <RowIdContext.Provider value="msg_pictures">
          <AttachmentImage
            attachment={PICTURE}
            access={ACCESS}
            style={{ width: 300, height: 188 }}
            resizeMode="cover"
          />
        </RowIdContext.Provider>
      </InViewStoreContext.Provider>,
    );
    await view.settle();
    expect(fetched).not.toHaveBeenCalled();
    expect(view.all('Image')).toHaveLength(0);

    await act(async () => rows.set(new Set(['msg_pictures'])));
    await view.settle();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(view.all('Image')).toHaveLength(1);

    await act(async () => rows.set(new Set(['msg_other'])));
    await view.settle();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(view.all('Image')).toHaveLength(1);
  });
});
