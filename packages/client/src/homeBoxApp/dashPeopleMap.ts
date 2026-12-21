/** Web Mercator for the dashboard's visible area. The map provider receives tile indices only.
 * Keep pins in the calling render, never in the tile cache or a map provider's marker API. */
import { sha256Hex } from '@whombat/core/audit';
import type { DashPeople } from './dashPeopleReact';

export const MAP_CREDIT = '© OpenStreetMap contributors';
export const MAP_LICENSE = 'https://www.openstreetmap.org/copyright';
export const MAP_TILE = 256;
export const MAP_HEIGHT = 232;
export const MAP_MAX_ZOOM = 18;

export function peopleMapKey(box: string, person: string) {
  return `whombat.peopleMap.${sha256Hex(JSON.stringify([box, person]))}`;
}

export function peopleMapPins(data: DashPeople, you: string) {
  if (
    !data.person ||
    !data.liveSupported ||
    data.liveError ||
    !data.live ||
    (data.status !== 'ready' && data.status !== 'empty')
  )
    return [];
  return data.live.locations.flatMap((fix) => {
    const row = data.rows.find((r) => r.person === fix.person);
    const mine = data.person === fix.person;
    if (!mine && (!data.sharing || !row || row.you)) return [];
    return [{ ...fix, name: row?.name ?? you, label: mine ? you : (row?.name ?? you) }];
  });
}

export type PeopleMapPin = ReturnType<typeof peopleMapPins>[number];
type Projected = { x: number; y: number; pin: PeopleMapPin };

function project(pin: PeopleMapPin): Projected {
  const { latitude, longitude } = pin.point;
  return {
    pin,
    x: (longitude + 180) / 360,
    y: (1 - Math.asinh(Math.tan(clampedRadians(latitude))) / Math.PI) / 2,
  };
}

// Cut the world in its widest empty gap, so neighbours on opposite sides of 180° stay together.
function unwrap(points: Projected[]) {
  const xs = points.map((p) => p.x).sort((a, b) => a - b);
  let largest = 0,
    start = 0;
  xs.forEach((x, i) => {
    const next = xs[i + 1] ?? (xs[0] ?? 0) + 1;
    if (next - x > largest) {
      largest = next - x;
      start = xs[i + 1] ?? 0;
    }
  });
  for (const point of points) if (point.x < start) point.x += 1;
}

function visibleTiles(left: number, top: number, width: number, zoom: number, size: number) {
  const tiles = [];
  const n = 2 ** zoom;
  for (let col = Math.floor(left / size); col * size < left + width; col++) {
    const x = ((col % n) + n) % n;
    for (let y = Math.max(0, Math.floor(top / size)); y < n && y * size < top + MAP_HEIGHT; y++) {
      tiles.push({
        key: `${zoom}/${col}/${y}`,
        url: `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`,
        left: col * size - left,
        top: y * size - top,
      });
    }
  }
  return tiles;
}

export function peopleMapView(
  pins: PeopleMapPin[],
  width: number,
  focus: string | null,
  requestedZoom: number | null,
) {
  if (!pins.length || !Number.isFinite(width) || width < 1) return null;
  const points = pins.map(project);
  unwrap(points);
  const target = points.find((p) => p.pin.person === focus);
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const west = Math.min(...xs),
    east = Math.max(...xs),
    north = Math.min(...ys),
    south = Math.max(...ys);
  // Leave the zoom rail clear and allow room for the point of each avatar and the map credit.
  const usable = Math.max(96, width - 150);
  const fit = Math.floor(
    Math.log2(Math.min(usable / (east - west), (MAP_HEIGHT - 112) / (south - north)) / MAP_TILE),
  );
  const zoom = Math.max(0, Math.min(MAP_MAX_ZOOM, requestedZoom ?? (target ? 16 : Math.min(15, fit))));
  // The full world at the lowest zoom can still be taller than a phone card.
  const tileSize =
    zoom === 0 && !target
      ? Math.min(
          MAP_TILE,
          Math.floor(usable / (east - west)),
          Math.floor((MAP_HEIGHT - 112) / (south - north)),
        )
      : MAP_TILE;
  const world = tileSize * 2 ** zoom;
  // Once the group no longer fits, zoom into a person instead of empty space between pins.
  const anchor = target ?? (requestedZoom !== null && zoom > Math.max(0, fit) ? points[0] : undefined);
  const cx = anchor?.x ?? (west + east) / 2;
  const cy = anchor?.y ?? (north + south) / 2;
  const left = Math.round(cx * world - (width - 44) / 2);
  const top = Math.round(cy * world - (MAP_HEIGHT + 16) / 2);
  const markers: { x: number; y: number; pin: PeopleMapPin; group: PeopleMapPin[] }[] = [];
  // A selected person gets the front of a stack even when everyone is at the same address.
  if (target) points.sort((a, b) => Number(b === target) - Number(a === target));
  for (const { x, y, pin } of points) {
    const px = Math.round((x + Math.round(cx - x)) * world - left),
      py = Math.round(y * world - top);
    if (px < 0 || px > width || py < 0 || py > MAP_HEIGHT) continue;
    const stack = markers.find((m) => Math.abs(px - m.x) < 46 && Math.abs(py - m.y) < 50);
    if (stack) stack.group.push(pin);
    else markers.push({ pin, group: [pin], x: px, y: py });
  }
  return { tiles: visibleTiles(left, top, width, zoom, tileSize), markers, zoom, tileSize };
}

type MapCoordinate = { latitude: number; longitude: number };

/** Move the centre by a distance on the tile grid. Clamp at the poles and wrap across the date line. */
export function peopleMapOffset(point: MapCoordinate, zoom: number, dx: number, dy: number): MapCoordinate {
  const size = MAP_TILE * 2 ** zoom;
  const longitude = ((((point.longitude + (dx * 360) / size + 180) % 360) + 360) % 360) - 180;
  const mercator = Math.asinh(Math.tan(clampedRadians(point.latitude))) - (2 * Math.PI * dy) / size;
  return {
    longitude,
    latitude: (Math.atan(Math.sinh(Math.max(-Math.PI, Math.min(Math.PI, mercator)))) * 180) / Math.PI,
  };
}

function clampedRadians(latitude: number) {
  return (Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI) / 180;
}

/** Web Mercator ground resolution at the centre of a small circle. */
export function peopleMapRadius(point: MapCoordinate, zoom: number, metres: number) {
  return (metres * MAP_TILE * 2 ** zoom) / (2 * Math.PI * 6378137 * Math.cos(clampedRadians(point.latitude)));
}
