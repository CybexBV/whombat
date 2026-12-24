/**
 * The Security page in fixture mode (Whombat security-watch.md): `things.security` as the runtime answers it for Mara's
 * house (a serious problem on two servers, an update that can wait, one that doesn't affect them and one they ignored),
 * Ignore with Bring it back, which answers with the page as it is then, and Update, which stays under way. Made-up
 * problems, names and ids only.
 *
 * i18n-ignore-file: the fixture world's own made-up answers, as the box would say them.
 */
import {
  compareSeverity,
  SECURITY_GROUPS,
  type SecurityFinding,
  type SecurityGroup,
  type SecurityView,
} from '@whombat/core';
import { PVE_THREAD } from './chatChannelFixtures';
import { DEFAULT_CHAT_ID } from './oneFixtures';

type Thread = NonNullable<SecurityFinding['thread']>;

const HOME_ASSISTANT = 'connection:con_fixture_ha';
const href = (thing: string) => `/things/${encodeURIComponent(thing)}`;
const cve = (id: string) => ({ id, url: `https://www.cve.org/CVERecord?id=${id}` });

const SEEDS: readonly SecurityFinding[] = [
  {
    id: 'sec_spiceterm',
    title: 'spiceterm',
    words:
      'Someone who can reach the Proxmox page could run commands on these servers. Yours can be reached from the internet, so update soon.',
    fix: 'Update to 3.4.3',
    severity: 'critical',
    severityWords: 'Critical',
    exploited: true,
    group: 'now',
    checking: false,
    targets: [
      { thing: 'server:pve-02', name: 'pve-02', href: href('server:pve-02'), installed: '3.4.1' },
      { thing: 'server:pve-01', name: 'pve-01', href: href('server:pve-01'), installed: '3.4.1' },
    ],
    advisories: [cve('CVE-2026-1234'), cve('CVE-2026-1235')],
    more: 2,
    foundAt: '2026-12-23T07:12:00.000Z',
    ask: 'What does the security problem in spiceterm mean for pve-01 and pve-02?',
    update: 'ready',
    thread: {
      conversationId: DEFAULT_CHAT_ID as Thread['conversationId'],
      threadRootId: PVE_THREAD as Thread['threadRootId'],
    },
  },
  {
    id: 'sec_home-assistant',
    title: 'Home Assistant',
    words: 'Someone already on your home network could read your camera pictures.',
    fix: 'Update to 2026.12.3',
    severity: 'high',
    severityWords: 'High',
    exploited: false,
    group: 'later',
    checking: true,
    targets: [
      { thing: HOME_ASSISTANT, name: 'Home Assistant', href: href(HOME_ASSISTANT), installed: '2026.12.1' },
    ],
    advisories: [cve('CVE-2026-2345')],
    more: 0,
    foundAt: '2026-12-23T09:40:00.000Z',
    ask: 'Can the security update for Home Assistant wait?',
  },
  {
    id: 'sec_openssh',
    title: 'openssh-server',
    words: 'It only works with a sign-in method that is switched off on the-falcon.',
    fix: 'Comes with the next Debian updates',
    severity: 'high',
    severityWords: 'High',
    exploited: false,
    group: 'fine',
    checking: false,
    targets: [
      {
        thing: 'server:the-falcon',
        name: 'the-falcon',
        href: href('server:the-falcon'),
        installed: '1:10.0p1-7',
      },
    ],
    advisories: [cve('CVE-2026-3456')],
    more: 0,
    foundAt: '2026-12-20T06:05:00.000Z',
    ask: 'Why doesn’t the security problem in openssh-server affect the-falcon?',
  },
  {
    id: 'sec_libxml2',
    title: 'libxml2',
    words: 'A broken file could make a program stop. Nothing on pve-01 opens files from strangers.',
    severity: 'medium',
    severityWords: 'Medium',
    exploited: false,
    group: 'later',
    checking: false,
    targets: [
      {
        thing: 'server:pve-01',
        name: 'pve-01',
        href: href('server:pve-01'),
        installed: '2.14.5+dfsg-0.1',
      },
    ],
    advisories: [cve('CVE-2026-4567')],
    more: 0,
    foundAt: '2026-12-18T21:30:00.000Z',
    ask: 'What does the security problem in libxml2 mean for pve-01?',
  },
];

const NOTE =
  'Whombat compares what it can see with public lists of security problems. A problem nobody has reported yet, or software it can’t see, isn’t here.';

function summary(list: readonly SecurityFinding[]): string {
  const now = list.filter((f) => f.group === 'now').length;
  const later = list.filter((f) => f.group === 'later').length;
  if (!now && !later) return 'Nothing to update';
  return [
    ...(now ? [`${now} ${now === 1 ? 'thing' : 'things'} to update now`] : []),
    ...(later ? [`${later} for later`] : []),
  ].join(' · ');
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export function createSecurityFixtures() {
  /** The findings the person ignores. */
  const ignored = new Set<string>(['sec_libxml2']);
  /** The ones the assistant is updating since Update was pressed. */
  const updating = new Set<string>();

  function view(now: number): SecurityView {
    const groupOf = (f: SecurityFinding): SecurityGroup => (ignored.has(f.id) ? 'ignored' : f.group);
    const findings = SEEDS.map((f) => ({
      ...f,
      group: groupOf(f),
      ...(updating.has(f.id) ? { update: 'doing' as const } : {}),
    })).sort(
      (a, b) =>
        SECURITY_GROUPS.indexOf(a.group) - SECURITY_GROUPS.indexOf(b.group) ||
        compareSeverity(a.severity, b.severity),
    );
    return {
      findings,
      places: [
        {
          thing: 'server:pve-01',
          name: 'pve-01',
          state: 'read',
          words: '1,204 packages compared',
          href: href('server:pve-01'),
        },
        {
          thing: 'server:pve-02',
          name: 'pve-02',
          state: 'read',
          words: '1,187 packages compared',
          href: href('server:pve-02'),
        },
        {
          thing: 'server:the-falcon',
          name: 'the-falcon',
          state: 'partly',
          words: '842 packages compared. Whombat can’t see the versions inside its containers.',
          href: href('server:the-falcon'),
        },
        {
          thing: HOME_ASSISTANT,
          name: 'Home Assistant',
          state: 'read',
          words: 'Version 2026.12.1 compared',
          href: href(HOME_ASSISTANT),
        },
        {
          name: 'studio',
          state: 'unsupported',
          words: 'Whombat can’t compare what is installed on a Mac yet.',
        },
        {
          name: 'Kept up to date by their makers',
          state: 'unsupported',
          words:
            'GitHub, Google and Notion. You don’t have to update these, so Whombat doesn’t compare them.',
          href: '/connected',
        },
        {
          name: 'Connections Whombat can’t compare',
          state: 'unsupported',
          words: 'Pterodactyl. If you run one of these yourself, keep it up to date.',
          href: '/connected',
        },
      ],
      summary: summary(findings),
      note: NOTE,
      readAt: new Date(now - 12 * 60_000).toISOString(),
    };
  }

  /** The page, Update, or Ignore and Bring it back on one finding; anything else goes on. */
  async function fetch(req: Request, inner: (req: Request) => Promise<Response>): Promise<Response> {
    const path = new URL(req.url, 'http://fixtures.local').pathname;
    if (req.method === 'GET' && /^\/api\/v1\/burrows\/[^/]+\/security$/.test(path))
      return json(view(Date.now()));
    if (req.method === 'POST' && /^\/api\/v1\/burrows\/[^/]+\/security\/update$/.test(path)) {
      const body = (await req.clone().json()) as { findingIds: string[] };
      for (const id of body.findingIds) updating.add(id);
      return json({ conversationId: DEFAULT_CHAT_ID, threadRootId: PVE_THREAD });
    }
    const press = /^\/api\/v1\/burrows\/[^/]+\/security\/([^/]+)\/ignore$/.exec(path);
    if (req.method === 'POST' && press?.[1]) {
      const id = decodeURIComponent(press[1]);
      const body = (await req.clone().json()) as { ignored: boolean };
      if (!SEEDS.some((f) => f.id === id))
        return json({ error: { code: 'not_found', message: 'That isn’t here any more.' } }, 404);
      if (body.ignored) ignored.add(id);
      else ignored.delete(id);
      return json(view(Date.now()));
    }
    return inner(req);
  }

  return { fetch };
}
