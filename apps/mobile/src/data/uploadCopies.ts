/**
 * The JPEGs the phone makes of a photo before it goes up (`photoUpload.ts`) live in the app's cache until the system
 * clears it, which can take weeks. Each one made is noted here and deleted once its upload is done, failed or cancelled
 * (`release`); whatever an upload cut short left behind goes as the app starts and at sign-out (`sweep`). Only a copy
 * the phone made is ever deleted, never the photo the person picked.
 */
import { Directory, File, Paths } from 'expo-file-system';

export interface UploadCopies {
  /** A copy the phone just made. */
  note(uri: string): void;
  /** Deletes the copies among `files` (the picked originals are left alone). */
  release(files: readonly { uri: string }[]): void;
  /** Deletes every copy, noted or left behind by an earlier run. */
  sweep(): void;
}

export function createUploadCopies(io: { remove(uri: string): void; removeAll(): void }): UploadCopies {
  const made = new Set<string>();
  return {
    note(uri) {
      made.add(uri);
    },
    release(files) {
      for (const { uri } of files) {
        if (!made.delete(uri)) continue;
        try {
          io.remove(uri);
        } catch {
          // Already gone, or the cache is being cleared: the next sweep takes what is left.
        }
      }
    },
    sweep() {
      made.clear();
      try {
        io.removeAll();
      } catch {
        // The folder may not exist yet.
      }
    },
  };
}

/** Where expo-image-manipulator saves what it renders. */
const copiesDir = () => new Directory(Paths.cache, 'ImageManipulator');

export const uploadCopies = createUploadCopies({
  remove(uri) {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
  removeAll() {
    const dir = copiesDir();
    if (dir.exists) dir.delete();
  },
});

/** The upload of these files is over (sent, failed or cancelled): the copies made for it go. */
export function releasePrepared(files: readonly { uri: string }[]): void {
  uploadCopies.release(files);
}

/** At start and sign-out: copies an earlier upload left behind go. */
export function sweepUploadCopies(): void {
  uploadCopies.sweep();
}
