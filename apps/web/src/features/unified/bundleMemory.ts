/**
 * Memory reclamation for pooled Whombat bundles when their view is unmounted (demoted to background).
 *
 * Disposes only in-memory `blob:` object URLs (encrypted IndexedDB still backs instant reload on re-promotion)
 * and trims the session's conditional read ETag cache to compact background bounds. Never runs while the
 * Whombat's view is still rendered (either as the focused box or inside All Whombats).
 */
import type { WhombatClient } from '@whombat/client';
import type { ApplianceSession } from '@whombat/client/session';
import type { AppServices } from '../../app/services';
import { hostedBoxPush } from '../../managed/ApplianceApp';
import type { DirectEnvironment } from '../../managed/connect';
import { createBoxLinkWebPush, createManagedWebPush, hasSavedBoxPush } from '../../managed/webPush';
import type { RailSelection } from './UnifiedApp';

export const BACKGROUND_ETAG_MAX_ENTRIES = 16;
export const BACKGROUND_ETAG_MAX_BYTES = 256 * 1024;

export interface ManagedBundleMemoryEntry {
  device: string;
  services: Pick<AppServices, 'resources'>;
  demoted?: boolean;
}

/** Builds push + passkey context for a pooled Whombat while reusing the bundle's single `WhombatClient`. */
export function buildBundlePushConfig(input: {
  isLiveSession: boolean;
  env: DirectEnvironment;
  session: ApplianceSession;
  device: string;
  hasOthers: () => boolean;
  client: () => WhombatClient;
}) {
  if (!input.isLiveSession) return {};
  if (input.env.control) {
    return {
      push: createManagedWebPush({
        control: input.env.control,
        session: input.session,
        device: input.device,
      }),
      control: input.env.control,
      personalPasskeys: input.env.control,
    };
  }
  if (input.env.pushVapidKey && window.isSecureContext) {
    return {
      push: createBoxLinkWebPush({
        pushVapidKey: input.env.pushVapidKey,
        session: input.session,
        device: input.device,
        fallback: hostedBoxPush({
          client: input.client,
          device: input.device,
          hasOthers: input.hasOthers,
        }),
      }),
      ...(input.env.personalPasskeyPut && {
        personalPasskeys: { personalPasskeyPut: input.env.personalPasskeyPut },
      }),
    };
  }
  if (window.isSecureContext && (!input.hasOthers() || hasSavedBoxPush(input.device))) {
    return {
      push: hostedBoxPush({
        client: input.client,
        device: input.device,
        hasOthers: input.hasOthers,
      }),
      ...(input.env.personalPasskeyPut && {
        personalPasskeys: { personalPasskeyPut: input.env.personalPasskeyPut },
      }),
    };
  }
  return {};
}

export function isBundleRendered(device: string, selection: RailSelection): boolean {
  if (selection.kind === 'all') return true;
  return selection.kind === 'box' && selection.device === device;
}

/**
 * Releases decoded object URLs and trims background ETag caches for any pooled Whombat whose view is no
 * longer rendered. Must be called post-commit (for example inside `useEffect`) after React unmounts the old view.
 */
export function trimDemotedBundles(
  bundles: ReadonlyMap<ApplianceSession, ManagedBundleMemoryEntry>,
  selection: RailSelection,
): void {
  for (const [session, entry] of bundles) {
    if (isBundleRendered(entry.device, selection)) {
      entry.demoted = false;
      continue;
    }
    if (entry.demoted) continue;
    entry.demoted = true;
    entry.services.resources?.dispose();
    session.trimEtags?.(BACKGROUND_ETAG_MAX_ENTRIES, BACKGROUND_ETAG_MAX_BYTES);
  }
}
