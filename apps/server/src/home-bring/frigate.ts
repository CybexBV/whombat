/**
 * Home's own login at Frigate: a user that can only look, made with the Whombat's admin login there.
 *
 * - **One user for each Home box.** Its name is `whombat_<home>_<tag><turn>`. The tag belongs to this connection and that box,
 *   so the user is found again without guessing. The turn is new each time one is made.
 * - **Its password is kept nowhere.** It follows from this Whombat's master key, the connection, the box and the whole name. When
 *   the owner removes the user at Frigate, the next one has another name and another password.
 * - **Only one that can look.** Before its login leaves, the Whombat signs in as that user and reads its role. One with
 *   another role isn't used, and if it was made just now it is removed again.
 * - **No answer isn't a no.** Only a login Frigate refuses means the user isn't Home's any more. When Frigate doesn't say,
 *   nothing is made, and the next yes finds what is there.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { BringProblem } from '@whombat/home-api/v2';
import { outsideCommandScope } from '../commit/scope';
import type { Services } from '../services';
import type { Asked, Asking } from './asking';
import { base32, frigateProfile, parseJsonBody } from './targets';

export interface HomeUser {
  readonly username: string;
  readonly password: string;
}
export type HomeUserResult =
  | { readonly ok: true; readonly user: HomeUser }
  | { readonly ok: false; readonly problem: BringProblem };

/** Of the users with Home's tag, so many are tried, and past so many none is added. */
const HOME_USERS_MAX = 3;
const NAME_TRIES = 3;
/** Frigate's table of users has room for 30 characters: 8 for `whombat_`, these, and 11 for `_<tag><turn>`. */
const HOME_NAME_MAX = 11;
const TAG_LENGTH = 5;
const TURN_LENGTH = 5;
const NAME_RE = /^whombat_[a-z0-9_]+_([a-z2-7]{5})[a-z2-7]{5}$/;
const SIGN_OUT_MS = 2_000;

/** What the user is called after its home: `whombat_linden_lane`. */
export function homeUserPrefix(home: string): string {
  const name = home
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, HOME_NAME_MAX)
    .replace(/_+$/, '');
  return `whombat_${name || 'home'}`;
}

/** The part of the name that says for which connection and Home box a user was made. */
function tagOf(services: Services, connection: string, box: string): string {
  const mac = services.custody.mac('home-bring/frigate-user/1', `${connection}\0${box}`);
  return base32(createHash('sha256').update(mac).digest(), TAG_LENGTH);
}

/** Frigate's users by name, or null when its answer can't be read: then nothing is made on a guess. */
function userNames(json: unknown): string[] | null {
  if (!Array.isArray(json)) return null;
  const names: string[] = [];
  for (const entry of json) {
    const name = typeof entry === 'string' ? entry : (entry as { username?: unknown } | null)?.username;
    if (typeof name !== 'string' || !name.trim()) return null;
    names.push(name.trim());
  }
  return names;
}

function sessionCookie(headers: Extract<Asked, { ok: true }>['headers']): string | null {
  const raw = headers['set-cookie'];
  for (const line of Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []) {
    const token = /^\s*frigate_token=([^;\s]+)/.exec(line)?.[1];
    if (token) return `frigate_token=${token}`;
  }
  return null;
}

const saysItExists = (res: Extract<Asked, { ok: true }>) =>
  res.status === 409 ||
  ((res.status === 400 || res.status === 422) &&
    /exist|duplicate|already|taken|unique|conflict/i.test(res.body.toString('utf8')));

/** `looks`: signed in, and all it can do is look. `more`: it can do more than that. `refused`: not with this password. */
type SignedIn = 'looks' | 'more' | 'refused' | { readonly problem: BringProblem };

async function signInAs(ask: Asking, user: HomeUser): Promise<SignedIn> {
  const login = await ask.plain({
    method: 'POST',
    path: '/api/login',
    json: { user: user.username, password: user.password },
  });
  if (!login.ok) return { problem: login.problem };
  if (login.status === 400 || login.status === 401 || login.status === 403) return 'refused';
  const cookie = login.status >= 200 && login.status < 300 ? sessionCookie(login.headers) : null;
  if (!cookie) return { problem: 'unreachable' };
  const read = await ask.plain({ path: '/api/profile', headers: { Cookie: cookie } });
  await ask.plain({ path: '/api/logout', headers: { Cookie: cookie }, within: SIGN_OUT_MS });
  if (!read.ok) return { problem: read.problem };
  if (read.status !== 200) return { problem: 'unreachable' };
  const profile = frigateProfile(read.body);
  return profile?.role === 'viewer' && profile.username === user.username ? 'looks' : 'more';
}

async function findOrMake(
  services: Services,
  ask: Asking,
  who: { readonly connection: string; readonly box: string; readonly home: string },
): Promise<HomeUserResult> {
  const tag = tagOf(services, who.connection, who.box);
  const userOf = (username: string): HomeUser => ({
    username,
    password: services.custody.mac('home-bring/frigate/1', `${who.connection}\0${who.box}\0${username}`),
  });

  const listed = await ask.signed({ path: '/api/users' });
  if (!listed.ok) return listed;
  if (listed.status === 401) return { ok: false, problem: 'sign_in' };
  if (listed.status === 403) return { ok: false, problem: 'no_login' };
  if (listed.status === 404) return { ok: false, problem: 'too_old' };
  if (listed.status !== 200) return { ok: false, problem: 'unreachable' };
  const names = userNames(parseJsonBody(listed.body));
  if (!names) return { ok: false, problem: 'refused' };

  const homes = names.filter((name) => NAME_RE.exec(name)?.[1] === tag);
  for (const username of homes.slice(0, HOME_USERS_MAX)) {
    const user = userOf(username);
    const is = await signInAs(ask, user);
    if (is === 'looks') return { ok: true, user };
    if (typeof is === 'object') return { ok: false, problem: is.problem };
  }
  // The owner changed the password or the role of every one of them. Another each time would never end.
  if (homes.length >= HOME_USERS_MAX) return { ok: false, problem: 'refused' };

  const prefix = homeUserPrefix(who.home);
  for (let i = 0; i < NAME_TRIES; i++) {
    const user = userOf(`${prefix}_${tag}${base32(randomBytes(TURN_LENGTH), TURN_LENGTH)}`);
    const made = await ask.signed({
      method: 'POST',
      path: '/api/users',
      json: { username: user.username, password: user.password, role: 'viewer' },
    });
    // Without an answer it may be there all the same.
    if (!made.ok && made.problem !== 'unreachable') return made;
    if (made.ok) {
      if (saysItExists(made)) continue;
      if (made.status === 401) return { ok: false, problem: 'sign_in' };
      if (made.status === 403) return { ok: false, problem: 'no_login' };
      if (made.status === 404) return { ok: false, problem: 'too_old' };
      if (made.status < 200 || made.status >= 300) return { ok: false, problem: 'refused' };
    }
    const is = await signInAs(ask, user);
    if (is === 'looks') return { ok: true, user };
    if (typeof is === 'object') return { ok: false, problem: is.problem };
    if (!made.ok && is === 'refused') return { ok: false, problem: 'unreachable' };
    // Not what was asked for, and nobody else knows its password: it goes again.
    await ask.signed({ method: 'DELETE', path: `/api/users/${encodeURIComponent(user.username)}` });
    return { ok: false, problem: is === 'more' ? 'no_login' : 'refused' };
  }
  return { ok: false, problem: 'refused' };
}

const underWay = new WeakMap<Services, Map<string, Promise<HomeUserResult>>>();

/**
 * Home's user at this Frigate: the one it has, or a new one. Whoever asks for the same (`same`: where it is and what it shows)
 * while one is being looked for gets that one, also from another session.
 */
export function homeUserAtFrigate(
  services: Services,
  ask: Asking,
  who: { readonly connection: string; readonly box: string; readonly home: string },
  same: string,
): Promise<HomeUserResult> {
  let all = underWay.get(services);
  if (!all) {
    all = new Map();
    underWay.set(services, all);
  }
  const running = all;
  const key = `${who.connection}\0${who.box}\0${same}`;
  const there = running.get(key);
  if (there) return there;
  const mine = outsideCommandScope(() => findOrMake(services, ask, who)).finally(() => running.delete(key));
  running.set(key, mine);
  return mine;
}
