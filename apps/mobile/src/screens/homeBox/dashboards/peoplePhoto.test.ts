import { beforeEach, expect, it, vi } from 'vitest';
import { pickPortrait } from './peoplePhoto';
import { centred, cropRect, moveFrame } from './portraitCrop';

const f = vi.hoisted(() => ({
  pick: vi.fn(),
  camera: vi.fn(),
  permission: vi.fn(),
  gallery: vi.fn(),
  crop: vi.fn(),
  save: vi.fn(),
  release: vi.fn(),
  note: vi.fn(),
  platform: { OS: 'android' },
}));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: f.pick }));
vi.mock('expo-image-picker', () => ({
  launchCameraAsync: f.camera,
  requestCameraPermissionsAsync: f.permission,
  launchImageLibraryAsync: f.gallery,
  CameraType: { front: 'front' },
}));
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
const active = () => true;
const preview = { uri: 'preview', width: 1200, height: 800 };
beforeEach(() => {
  vi.clearAllMocks();
  f.platform.OS = 'android';
});
it('defaults to a centred crop and clamps edges when moving and zooming', () => {
  expect(cropRect(preview, centred)).toEqual({ originX: 280, originY: 0, width: 640, height: 800 });
  expect(cropRect(preview, moveFrame(preview, centred, 2, 4, -4))).toEqual({
    originX: 0,
    originY: 400,
    width: 320,
    height: 400,
  });
  const tall = { width: 400, height: 1200 };
  expect(cropRect(tall, moveFrame(tall, centred, 17, -3, 8))).toEqual({
    originX: 300,
    originY: 0,
    width: 100,
    height: 125,
  });
  const pinched = moveFrame(preview, centred, 2, 0, 0, 0.25, 0.75);
  expect(cropRect(preview, pinched)).toEqual({ originX: 360, originY: 300, width: 320, height: 400 });
});
it('opens the full photo picker, crops only on save and releases every copy', async () => {
  const asset = { uri: 'file:///cache/ImagePicker/picked.jpg' };
  f.gallery.mockResolvedValueOnce({ assets: [asset] });
  f.save
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ uri: 'first', base64: 'a'.repeat(48001) })
    .mockResolvedValueOnce({ uri: 'second', base64: 'small' });
  const result = await pickPortrait('gallery', active);
  if (!result || result === 'denied') throw new Error('Missing frame');
  expect(f.permission).not.toHaveBeenCalled();
  expect(f.gallery).toHaveBeenCalledWith(
    expect.objectContaining({ mediaTypes: ['images'], allowsEditing: false, exif: false }),
  );
  expect(f.crop).not.toHaveBeenCalled();
  expect(await result.encode(moveFrame(result, centred, 2, 0.5))).toBe('small');
  expect(f.crop).toHaveBeenCalledWith({ originX: 280, originY: 200, width: 320, height: 400 });
  result.release();
  expect(f.release.mock.calls.map(([files]) => files[0].uri)).toEqual([
    asset.uri,
    'first',
    'second',
    preview.uri,
  ]);
});
it('checks camera permission, honours a cancelled request and never falls through to the library', async () => {
  f.permission.mockResolvedValueOnce({ granted: false }).mockResolvedValue({ granted: true });
  expect(await pickPortrait('camera', active)).toBe('denied');
  expect(await pickPortrait('camera', () => false)).toBeNull();
  expect(f.camera).not.toHaveBeenCalled();
  f.camera.mockResolvedValueOnce({ canceled: true });
  expect(await pickPortrait('camera', active)).toBeNull();
  expect(f.camera).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ mediaTypes: ['images'], cameraType: 'front', exif: false }),
  );
  expect(f.gallery).not.toHaveBeenCalled();
});
it('releases the local photo if the sheet closes while the camera is open', async () => {
  const asset = { uri: 'file:///cache/ImagePicker/shot.jpg' };
  f.permission.mockResolvedValueOnce({ granted: true });
  f.camera.mockResolvedValueOnce({ assets: [asset] });
  expect(await pickPortrait('camera', vi.fn().mockReturnValueOnce(true).mockReturnValue(false))).toBeNull();
  expect(f.release).toHaveBeenCalledWith([asset]);
  expect(f.save).not.toHaveBeenCalled();
});
it('releases the iOS import on failure and never deletes an original', async () => {
  f.platform.OS = 'ios';
  for (const uri of ['file:///private/var/app/tmp/image.jpg', 'file:///var/app/Documents/original.jpg']) {
    f.pick.mockResolvedValueOnce({ assets: [{ uri }] });
    f.save.mockRejectedValueOnce(new Error('decode'));
    await expect(pickPortrait('files', active)).rejects.toThrow('decode');
  }
  expect(f.note.mock.calls).toEqual([['file:///private/var/app/tmp/image.jpg']]);
  expect(f.release).toHaveBeenCalledTimes(1);
});
it('does nothing after cancellation', async () => {
  f.pick.mockResolvedValueOnce({ canceled: true });
  expect(await pickPortrait('files', active)).toBeNull();
  expect(f.note).not.toHaveBeenCalled();
});
