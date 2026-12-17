/**
 * The optional screenshot for a question about the move: one picture from the system picker, made again on the phone
 * as a JPEG of at most 2048 pixels (no location or camera details) before it is shown or sent. MoveQuestion loads this
 * file on the first pick.
 */
import { type MoveScreenshot, moveScreenshotProblem } from '@whombat/client/home-box-app';
import * as ImagePicker from 'expo-image-picker';
import type { PickedFile } from '../data/attachments';
import { prepareFinancePhoto } from '../data/photoUpload';
import { releasePrepared } from '../data/uploadCopies';
import { expoFileApi } from '../managed/expoFiles';
import { fileChunkSource } from '../managed/files';

export type Shot = MoveScreenshot & { release(): void; aspect: number };
export type ShotProblem = 'type' | 'big' | 'failed';

/** One picture from the system picker, made again as a JPEG of at most 2048 pixels; null when the person cancelled. */
export async function pickShot(locale: string | undefined): Promise<Shot | ShotProblem | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: false,
    exif: false,
    quality: 1,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) return null;
  const file: PickedFile | null = await prepareFinancePhoto(asset, 0, new Date(), locale);
  if (!file) return 'failed';
  const problem = moveScreenshotProblem({ type: file.type, size: file.size });
  if (problem) {
    releasePrepared([file]);
    return problem;
  }
  const source = fileChunkSource(expoFileApi, file, locale);
  return {
    type: file.type,
    size: file.size,
    preview: file.uri,
    aspect: asset.width && asset.height ? asset.width / asset.height : 16 / 9,
    read: source.read,
    release: () => {
      source.close();
      releasePrepared([file]);
    },
  };
}
