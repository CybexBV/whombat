import { HOME_KIT_MAX_BYTES } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { chooseBackupSink } from '../managed/backupFileSave';
import { pickHomeKit, saveHomeKit } from './recoveryFiles';

const picker = vi.hoisted(() => ({
  getDocumentAsync: vi.fn(),
  readBytes: vi.fn(),
  close: vi.fn(),
}));
vi.mock('../managed/backupFileSave', () => ({ chooseBackupSink: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: picker.getDocumentAsync }));
vi.mock('expo-file-system', () => ({
  FileMode: { ReadOnly: 'read' },
  File: class {
    open() {
      return picker;
    }
  },
}));

describe('portable Home kit files on the phone', () => {
  it('backs out quietly and discards a partial save if the document provider fails', async () => {
    const sink = { write: vi.fn(), close: vi.fn(), abort: vi.fn() };
    vi.mocked(chooseBackupSink).mockResolvedValueOnce(null).mockResolvedValue(sink);
    const save = () => saveHomeKit('kit.json', 'encrypted');
    expect(await save()).toBe(false);
    expect(await save()).toBe(true);
    expect(sink.write).toHaveBeenCalledWith(new TextEncoder().encode('encrypted'));
    expect(sink.close).toHaveBeenCalledTimes(1);
    sink.write.mockRejectedValueOnce(new Error('full'));
    await expect(save()).rejects.toThrow('full');
    expect(sink.abort).toHaveBeenCalledTimes(1);
  });

  it('bounds the read even with no size, never asks for a cache copy and closes the file', async () => {
    const uri = 'content://example.com/kit.json';
    picker.getDocumentAsync
      .mockResolvedValueOnce({ canceled: true })
      .mockResolvedValueOnce({ canceled: false, assets: [{ uri, size: HOME_KIT_MAX_BYTES + 1 }] })
      .mockResolvedValue({ canceled: false, assets: [{ uri }] });
    expect(await pickHomeKit()).toBeNull();
    expect(await pickHomeKit()).toBe('');
    expect(picker.readBytes).not.toHaveBeenCalled();
    picker.readBytes.mockReturnValueOnce(new Uint8Array(HOME_KIT_MAX_BYTES + 1));
    expect(await pickHomeKit()).toBe('');
    picker.readBytes.mockReturnValueOnce(new TextEncoder().encode('encrypted'));
    expect(await pickHomeKit()).toBe('encrypted');
    expect(picker.readBytes).toHaveBeenCalledWith(HOME_KIT_MAX_BYTES + 1);
    expect(picker.getDocumentAsync).toHaveBeenCalledWith(
      expect.objectContaining({ copyToCacheDirectory: false }),
    );
    expect(picker.close).toHaveBeenCalledTimes(2);
  });
});
