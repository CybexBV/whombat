/**
 * The one way the rest of the accountant's documents reach the file readers (`formats/`): reading one file, reviewing a
 * ZIP and taking the chosen files out of it. Kept behind this object so a test can read its own made-up files without
 * the real formats, and so the readers stay swappable as one piece.
 */
import {
  type AccountantFileInput,
  type AccountantRead,
  type AccountantZipReview,
  accountantZipFiles,
  readAccountantFile,
  reviewAccountantZip,
} from './formats/index';

export interface AccountantReaders {
  readFile(input: AccountantFileInput): Promise<AccountantRead>;
  reviewZip(path: string): Promise<AccountantZipReview>;
  zipFiles(path: string, wanted: ReadonlySet<string>): AsyncIterable<{ path: string; bytes: Buffer }>;
}

const real: AccountantReaders = {
  readFile: readAccountantFile,
  reviewZip: reviewAccountantZip,
  zipFiles: accountantZipFiles,
};

let current: AccountantReaders = real;

/** The readers in use. */
export function accountantReaders(): AccountantReaders {
  return current;
}

/** Puts other readers in place (tests); returns what puts the real ones back. */
export function useAccountantReaders(readers: Partial<AccountantReaders>): () => void {
  current = { ...real, ...readers };
  return () => {
    current = real;
  };
}
