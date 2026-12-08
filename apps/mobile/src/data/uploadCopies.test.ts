/** The JPEGs made for an upload go once it is over, never the picked photo. */
import { describe, expect, it, vi } from 'vitest';
import { createUploadCopies } from './uploadCopies';

describe('upload copies', () => {
  it('deletes only the copies it made, once', () => {
    const io = { remove: vi.fn(), removeAll: vi.fn() };
    const copies = createUploadCopies(io);
    copies.note('file:///cache/ImageManipulator/a.jpg');
    copies.release([{ uri: 'file:///cache/ImageManipulator/a.jpg' }, { uri: 'file:///photos/picked.heic' }]);
    copies.release([{ uri: 'file:///cache/ImageManipulator/a.jpg' }]);
    expect(io.remove).toHaveBeenCalledTimes(1);
    expect(io.remove).toHaveBeenCalledWith('file:///cache/ImageManipulator/a.jpg');
  });

  it('a failed delete doesn’t stop the others', () => {
    const io = {
      remove: vi.fn((uri: string) => {
        if (uri.endsWith('a.jpg')) throw new Error('gone');
      }),
      removeAll: vi.fn(),
    };
    const copies = createUploadCopies(io);
    copies.note('a.jpg');
    copies.note('b.jpg');
    expect(() => copies.release([{ uri: 'a.jpg' }, { uri: 'b.jpg' }])).not.toThrow();
    expect(io.remove).toHaveBeenCalledWith('b.jpg');
  });

  it('a sweep empties the folder and forgets what it noted', () => {
    const io = { remove: vi.fn(), removeAll: vi.fn() };
    const copies = createUploadCopies(io);
    copies.note('a.jpg');
    copies.sweep();
    copies.release([{ uri: 'a.jpg' }]);
    expect(io.removeAll).toHaveBeenCalledTimes(1);
    expect(io.remove).not.toHaveBeenCalled();
  });
});
