import { z } from 'zod';

const results = z
  .array(
    z.object({
      display_name: z.string().max(512),
      lat: z.coerce.number().min(-90).max(90),
      lon: z.coerce.number().min(-180).max(180),
    }),
  )
  .max(5);
let nextSearch = 0;

/** Only an explicit submission may disclose an address. Never autocomplete or send a device position. */
export async function searchPlaceAddress(query: string) {
  const q = query.trim();
  if (!q || q.length > 256) return [];
  if (Date.now() < nextSearch) throw new Error('search_busy');
  nextSearch = Date.now() + 1000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(
      'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=' + encodeURIComponent(q),
      {
        credentials: 'omit',
        referrerPolicy: 'origin',
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': 'WhombatHome/1.0 (https://whombat.com)' },
      },
    );
    if (!response.ok) throw new Error('search_failed');
    return results
      .parse(await response.json())
      .map(({ display_name, lat, lon }) => ({ name: display_name, latitude: lat, longitude: lon }));
  } finally {
    clearTimeout(timeout);
  }
}
