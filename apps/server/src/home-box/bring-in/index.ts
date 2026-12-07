/** Bring in: Home Assistant summed up for the Home box, from the connection, a GitHub repository or an uploaded zip. */
import type { HomeAssistantSummary } from '@whombat/home-api';
import { summaryFromFiles } from './from-files';
import { type GithubReader, githubConfigFiles } from './github';
import { openZipConfig } from './zip';

export { BringInError, HaReadError, SummaryTooBigError } from './errors';
export {
  findConfigRoot,
  type HaConfigFile,
  type HaConfigFiles,
  isAllowedConfigPath,
} from './files';
export { summaryFromFiles } from './from-files';
export { type HaReadAccess, summaryFromHomeAssistant } from './from-ha';
export { type GithubConfigFiles, type GithubReader, githubConfigFiles } from './github';
export { openZipConfig, type ZipConfigFiles } from './zip';

/** The summary of the configuration in a GitHub repository (`ref` left out: its default branch). */
export async function summaryFromGithub(
  adapter: GithubReader,
  repo: string,
  ref: string | undefined,
  readAt: Date,
): Promise<HomeAssistantSummary> {
  return summaryFromFiles(await githubConfigFiles(adapter, repo, ref), 'github', readAt);
}

/** The summary of an uploaded zip on disk; the caller deletes the file afterwards. */
export async function summaryFromZip(filePath: string, readAt: Date): Promise<HomeAssistantSummary> {
  const zip = await openZipConfig(filePath);
  try {
    return await summaryFromFiles(zip, 'upload', readAt);
  } finally {
    await zip.close();
  }
}
