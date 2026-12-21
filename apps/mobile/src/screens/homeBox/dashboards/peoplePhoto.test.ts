import { beforeEach, expect, it, vi } from 'vitest';
import { pickPortrait } from './peoplePhoto';

const f = vi.hoisted(() => ({
  pick: vi.fn(),
  crop: vi.fn(),
  save: vi.fn(),
  release: vi.fn(),
  note: vi.fn(),
  platform: { OS: 'android' },
}));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: f.pick }));
vi.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' }, document: { uri: 'file:///var/app/Documents/' } },
}));
vi.mock('react-native', () => ({ Platform: f.platform }));
vi.mock('../../../data/uploadCopies', () => ({ uploadCopies: { note: f.note, release: f.release } }));
vi.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: () => ({
      crop(rect: unknown) {
        f.crop(rect);
        return this;
      },
      resize() {
        return this;
      },
      renderAsync: async () => ({ width: 1200, height: 800, saveAsync: f.save, release() {} }),
      release() {},
    }),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  f.platform.OS = 'android';
});
it('centres the crop and releases both oversized and accepted JPEGs and the picker copy', async () => {
  const asset = { uri: 'file:///cache/DocumentPicker/temporary.png' };
  f.pick.mockResolvedValueOnce({ assets: [asset] });
  f.save
    .mockResolvedValueOnce({ uri: 'first', base64: 'a'.repeat(48001) })
    .mockResolvedValueOnce({ uri: 'second', base64: 'small' });
  expect(await pickPortrait()).toBe('small');
  expect(f.crop).toHaveBeenCalledWith({ originX: 280, originY: 0, width: 640, height: 800 });
  expect(f.release.mock.calls.map(([files]) => files[0].uri)).toEqual(['first', 'second', asset.uri]);
});
it('releases the iOS import on failure and never deletes an original', async () => {
  f.platform.OS = 'ios';
  for (const uri of ['file:///private/var/app/tmp/image.jpg', 'file:///var/app/Documents/original.jpg']) {
    f.pick.mockResolvedValueOnce({ assets: [{ uri }] });
    f.save.mockRejectedValueOnce(new Error('decode'));
    await expect(pickPortrait()).rejects.toThrow('decode');
  }
  expect(f.note.mock.calls).toEqual([['file:///private/var/app/tmp/image.jpg']]);
  expect(f.release).toHaveBeenCalledTimes(1);
});
it('does nothing after cancellation', async () => {
  f.pick.mockResolvedValueOnce({ canceled: true });
  expect(await pickPortrait()).toBeNull();
  expect(f.note).not.toHaveBeenCalled();
});
