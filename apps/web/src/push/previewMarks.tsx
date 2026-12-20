import type { ApplianceRegistry } from '@whombat/client/managed';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { WhombatMark } from '../features/unified/WhombatMark';
import { whombatIdentities } from '../features/unified/whombatIdentity';
import {
  type PushBoxName,
  readSavedPushSync,
  syncPushWhombatNames,
  watchPushNames,
} from '../managed/webPush';

type Box = Pick<WhombatPoolSnapshot, 'device' | 'name' | 'accent'> & { peerId: string };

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

/** Names and marks never go to Control. Recheck the pins when a choice changes on Manage,
 * which stays open even when the pool has unmounted. A sign-out cancels unfinished pictures. */
export function syncPreviewMarks(
  snapshots: readonly Pick<WhombatPoolSnapshot, 'device' | 'name' | 'accent' | 'status' | 'appliance'>[],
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
    let generation = 0;
    function refresh() {
      const current = ++generation;
      const endpoint = readSavedPushSync()?.address;
      if (!navigator.serviceWorker?.controller) return false;
      const known = boxes.filter(({ device, peerId }) => {
        const record = registry.get(device);
        return record?.enrolled && record.peerId === peerId;
      });
      if (!endpoint || !known.length || known.length + homes.length < 2) {
        syncPushWhombatNames(endpoint, [...known, ...homes]);
        return false;
      }
      void drawMarks(known)
        .catch(() => known)
        .then((drawn) => {
          if (current === generation && readSavedPushSync()?.address === endpoint)
            syncPushWhombatNames(endpoint, [...drawn, ...homes]);
        });
      return true;
    }
    if (!refresh()) return;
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
