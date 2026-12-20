import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import type { ApplianceRegistry } from '@whombat/client/managed';
import { type WhombatPoolSnapshot, whombatNames } from '@whombat/client/unified';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { homePushCodes, readHomePushes } from '../features/homeBoxApp/homePushPeek';
import { homeBoxDisplayName } from '../features/homeBoxApp/lazyHub';
import { WhombatMark } from '../features/unified/WhombatMark';
import { distinguishWhombats, whombatIdentities } from '../features/unified/whombatIdentity';
import { getWipeAllEpoch } from '../managed/browserCacheWipe';
import {
  type PushBoxName,
  readSavedPushSync,
  syncPushWhombatNames,
  watchPushNames,
} from '../managed/webPush';

type Box = Pick<WhombatPoolSnapshot, 'device' | 'name' | 'accent'> & { peerId: string };

/** Only homes that send alerts here count. Each can have its own push address. */
export function pushHomeNames(
  entries: readonly Pick<HomeBoxEntry, 'box' | 'name' | 'fingerprint'>[],
): PushBoxName[] {
  const saved = readHomePushes();
  return entries.flatMap((e) => {
    const push = saved[e.box];
    return push?.device
      ? [{ device: push.device, name: homeBoxDisplayName(e), home: true, endpoint: push.endpoint }]
      : [];
  });
}

/** Copy the actual switcher tile to a local PNG. Only the app's own Lucide glyph goes into
 * the SVG image. A letter, even punctuation from a box name, is always drawn as plain text. */
async function png(tile: HTMLElement): Promise<string | null> {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const style = getComputedStyle(tile);
  const scale = size / Number.parseFloat(style.width);
  ctx.fillStyle = style.backgroundColor;
  ctx.roundRect(0, 0, size, size, Number.parseFloat(style.borderTopLeftRadius) * scale);
  ctx.fill();
  const svg = tile.querySelector('svg');
  if (svg) {
    const glyph = new Image();
    const width = Math.round(Number(svg.getAttribute('width')) * scale);
    const offset = (size - width) / 2;
    svg.setAttribute('color', style.color);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(width));
    glyph.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
    await glyph.decode();
    ctx.drawImage(glyph, offset, offset);
  } else {
    ctx.fillStyle = style.color;
    ctx.font = `${style.fontWeight} ${Number.parseFloat(style.fontSize) * scale}px ${style.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tile.textContent ?? '', size / 2, size / 2, size);
  }
  return canvas.toDataURL('image/png');
}

async function drawMarks(boxes: Box[]): Promise<PushBoxName[]> {
  // Sync may have started in a React effect. Collect all the tiles together, outside that render.
  await Promise.resolve();
  const holder = document.createElement('div');
  holder.hidden = true;
  document.body.append(holder);
  const root = createRoot(holder);
  try {
    flushSync(() =>
      root.render(
        boxes.map((box) => (
          <WhombatMark
            key={box.device}
            name={box.name}
            accent={box.accent}
            choice={whombatIdentities.get(box.peerId)}
          />
        )),
      ),
    );
    return Promise.all(
      boxes.map(async (box, i) => ({
        ...box,
        icon: await png(holder.children[i] as HTMLElement).catch(() => null),
      })),
    );
  } finally {
    root.unmount();
    holder.remove();
  }
}

/** Names and marks never go to Control. Both Manage and the open app can supply the pinned boxes. */
export function syncPreviewMarks(
  snapshots: readonly (Pick<WhombatPoolSnapshot, 'device' | 'name' | 'accent' | 'appliance'> &
    Partial<Pick<WhombatPoolSnapshot, 'status'>>)[],
  registry: Pick<ApplianceRegistry, 'get'>,
  homes: PushBoxName[],
) {
  const boxes = snapshots.flatMap(({ device, name, accent, status, appliance }) => {
    const peerId = appliance?.peerId ?? registry.get(device)?.peerId;
    return peerId && status !== 'revoked' && status !== 'unenrolled'
      ? [{ device, name, accent, peerId }]
      : [];
  });
  watchPushNames(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    const epoch = getWipeAllEpoch();
    let generation = 0;
    const pinned = ({ device, peerId }: Box) => {
      const record = registry.get(device);
      return record?.enrolled && record.peerId === peerId;
    };
    async function send() {
      const current = ++generation;
      const endpoint = readSavedPushSync()?.address;
      const stale = () =>
        current !== generation || epoch !== getWipeAllEpoch() || readSavedPushSync()?.address !== endpoint;
      // On a hard reload the active worker can receive pushes without controlling this page.
      const worker = workers.controller ?? (await workers.getRegistration?.('/sw.js'))?.active;
      if (!worker || stale()) return;
      const known = boxes.filter(pinned);
      const drawn =
        endpoint && known.length && known.length + homes.length > 1
          ? await drawMarks(known).catch(() => known)
          : known;
      if (stale()) return;
      if (!known.every(pinned)) return refresh();
      if (homes.length) worker.postMessage({ type: 'homes', homes: homePushCodes() });
      // Draw the real initial first. Only the preview text gets the distinguishing code.
      const labelled = distinguishWhombats(drawn, whombatNames(known));
      syncPushWhombatNames(endpoint, [...labelled, ...homes], undefined, worker);
    }
    function refresh() {
      void send().catch(() => {
        // A browser can block the registration or stop the worker while we draw.
      });
    }
    refresh();
    const off = whombatIdentities.subscribe(refresh);
    const theme = new MutationObserver(refresh);
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    return () => {
      generation++;
      off();
      theme.disconnect();
    };
  });
}
