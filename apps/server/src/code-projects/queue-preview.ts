import { api, usableTimeZone } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { burrows } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { codeProjectRow } from './store';

/** Only the schedule goes through settings_change. An approval for a plan can only come from the owner. */
export async function queuePreview(
  db: Db,
  burrowId: string,
  full: Record<string, unknown>,
  locale: string | null,
) {
  const { params, body } = api.codeProjects.schedule;
  const { codeProjectId } = params.parse(full.params);
  const { queue } = body.parse(full.body);
  const row = await codeProjectRow(db, burrowId, codeProjectId);
  if (!row || row.hiddenAt) return null;
  const name = row.name.replace(/\s+/gu, ' ').slice(0, 120);
  if (!queue.enabled) return [tServer(locale, 'codeProjects.queue.off', { name })];
  const [box] = await db.select({ zone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId));
  const timeZone = usableTimeZone(box?.zone);
  const hour = (n: number) => `${String(n).padStart(2, '0')}:00`;
  const hours =
    queue.startHour === queue.endHour
      ? tServer(locale, 'codeProjects.queue.allDay')
      : `${hour(queue.startHour)}–${hour(queue.endHour)}`;
  return [
    tServer(locale, 'codeProjects.queue.on', { name }),
    `${hours} · ${timeZone}`,
    tServer(locale, 'codeProjects.queue.limit', { n: queue.limit }),
    tServer(locale, queue.stopOnDecision ? 'codeProjects.queue.wait' : 'codeProjects.queue.continue'),
    queue.expiresAt
      ? tServer(locale, 'codeProjects.queue.until', {
          when: new Intl.DateTimeFormat(locale ?? 'en-GB', {
            timeZone,
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(new Date(queue.expiresAt)),
        })
      : tServer(locale, 'codeProjects.queue.repeat'),
  ];
}
