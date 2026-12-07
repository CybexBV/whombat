/**
 * A GitHub repository holding Home Assistant's configuration, as `HaConfigFiles`. One read of the branch's tree finds
 * the configuration's folder; after that only allowed files are fetched, by their blob id, and never more bytes than
 * Bring in reads of that file.
 */
import { type GhTreeFile, type GitHubAdapter, GitHubError } from '../../github/adapter';
import { bringInError } from './errors';
import { filesUnder, findConfigRoot, type HaConfigFiles, isAllowedConfigPath, maxBytesFor } from './files';

export interface GithubConfigFiles extends HaConfigFiles {
  /** GitHub cut the repository's tree short: files past the cut can't be read. */
  readonly truncated: boolean;
}

export type GithubReader = Pick<GitHubAdapter, 'branchTree' | 'blobAt'>;

function githubProblem(err: unknown): never {
  if (err instanceof GitHubError && err.status === 404) throw bringInError('github', 'not_found');
  throw bringInError('github', 'unreadable');
}

export async function githubConfigFiles(
  adapter: GithubReader,
  repo: string,
  ref: string | undefined,
): Promise<GithubConfigFiles> {
  const tree = await adapter.branchTree(repo, ref ?? 'HEAD').catch(githubProblem);
  if (!tree) throw bringInError('github', 'not_found');
  const root = findConfigRoot(tree.files.map((f) => f.path));
  if (root === null) throw bringInError('github', 'no_config');

  const byPath = new Map<string, GhTreeFile>();
  for (const file of tree.files) {
    if (file.path.startsWith(root)) byPath.set(file.path.slice(root.length), file);
  }

  return {
    truncated: tree.truncated,
    async read(path) {
      if (!isAllowedConfigPath(path)) return { kind: 'missing' };
      const file = byPath.get(path);
      if (!file) return { kind: 'missing' };
      const max = maxBytesFor(path);
      if (file.size > max) return { kind: 'too_big' };
      const blob = await adapter.blobAt(repo, file.sha, max).catch(githubProblem);
      if (!blob) return { kind: 'missing' };
      if (blob.kind === 'too_large') return { kind: 'too_big' };
      return blob.bytes.byteLength > max ? { kind: 'too_big' } : { kind: 'file', bytes: blob.bytes };
    },
    async list(dir) {
      return filesUnder([...byPath.keys()].filter(isAllowedConfigPath), dir);
    },
  };
}
