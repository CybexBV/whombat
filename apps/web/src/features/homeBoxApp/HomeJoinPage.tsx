/**
 * An invite link opened on the web (`app.whombat.com/home/join#<box>.<code>[.<host>]`, docs/decisions/home.md): Add a
 * box's invite step, using the link at once. With the Home box's own address in the link it goes straight there;
 * otherwise through one of the person's Whombats that sees the Home box at home; with neither it says so. Closing goes
 * back to where the app starts; a Home box added opens its pages.
 */

import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { readHomeInviteLink } from '@whombat/client/home-box-app';
import { AddBoxDialog } from './AddBoxDialog';
import { HOME_JOIN_PATH } from './homeOnlyPath';

/** The invite in the address's fragment, when it is one. */
export function inviteOfHash(hash: string): string | null {
  let text = hash.replace(/^#/, '');
  try {
    text = decodeURIComponent(text);
  } catch {
    return null;
  }
  return readHomeInviteLink(text) ? text : null;
}

export function HomeJoinPage() {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const navigate = useNavigate();
  const router = useRouter();
  const invite = inviteOfHash(hash);
  return (
    <AddBoxDialog
      open
      start="invite"
      {...(invite && { invite })}
      onClose={() => {
        // A Home box added has opened its pages already: only a join left here goes back.
        if (router.history.location.pathname === HOME_JOIN_PATH) void navigate({ to: '/' as never });
      }}
    />
  );
}
