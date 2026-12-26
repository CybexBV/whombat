/**
 * An account's own pages (4.32; Whombat docs/decisions/multi-box.md): pages beside its boxes that Whombat's
 * service lists for that account alone. The hosted app shows each with the boxes and opens its address, and that is all:
 * no connection to it, no key and no right. They are in no other answer, so an app or a box that doesn't ask hears
 * nothing of them. Not cross-language: only the hosted app and control use these.
 */
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { z } from 'zod';
import { controlEndpoint } from './endpoint.js';

const ADDRESS = new RegExp(
  `^https://([a-z0-9]+(?:-[a-z0-9]+)*)\\.${HOSTED_APP_RP_ID.replaceAll('.', '\\.')}$`,
);

/**
 * Where a page is: `https://<name>.app.whombat.com` and nothing more, one plain name directly below the hosted app's
 * address. No path, port, user, query, fragment or closing slash, no capitals and no `xn--` name. Control checks it
 * before it answers and the app before it shows the page, so nobody is sent anywhere else.
 */
export const OwnPageAddress = z
  .string()
  .max(100)
  .refine((v) => {
    const name = ADDRESS.exec(v)?.[1];
    return name !== undefined && name.length <= 63;
  }, 'Not a page directly below the hosted app’s address');
export type OwnPageAddress = z.infer<typeof OwnPageAddress>;

/** Characters that count as letters or symbols and draw nothing: Hangul's fillers, an empty Braille cell, a silent note. */
const BLANK = /[\u115f\u1160\u2800\u3164\uffa0\u{1d159}]/gu;

/** A page's name on one line that can be read: something to see in it, no control characters, no space around it. */
export const OwnPageName = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[^\s\p{Cc}\p{Cf}](?:[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*[^\s\p{Cc}\p{Cf}])?$/u)
  .refine((v) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(v.replace(BLANK, '')), 'Nothing to see in this name');
export type OwnPageName = z.infer<typeof OwnPageName>;

export const OwnPage = z.object({
  /** What the account calls it (`Workshop`): the account's own data, never something an app knows. */
  name: OwnPageName,
  address: OwnPageAddress,
  /** Whether what it opens can be reached now; absent when control doesn't know. */
  reachable: z.boolean().optional(),
});
export type OwnPage = z.infer<typeof OwnPage>;

/** The most pages an account can have; an app shows no more than this either. */
export const OWN_PAGES_MAX = 10;

/** `account.pages`: the account's pages that are on now; none for nearly everybody. */
export const OwnPages = z.object({ pages: z.array(OwnPage).max(OWN_PAGES_MAX) });
export type OwnPages = z.infer<typeof OwnPages>;

export const pagesApi = {
  list: controlEndpoint({
    id: 'account.pages',
    method: 'GET',
    path: '/account/pages',
    auth: 'session',
    summary:
      'The account’s own pages beside its boxes (4.32), for that account alone: one that is off or gone isn’t listed. Reads only. An older control answers 404: the account has none.',
    response: OwnPages,
  }),
} as const;
