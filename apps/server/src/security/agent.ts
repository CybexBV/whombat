/**
 * `security_check` (docs/decisions/security-watch.md): what the page shows, for the assistant, and one CVE by its id
 * (“does this affect us?”): what the public record says and whether an affected version runs anywhere Whombat can
 * see. Read-only, and only in a turn for the person. Only a CVE the person named is asked for by its id.
 */
import { type McpToolInput, type McpToolOutput, severityOfScore } from '@whombat/core';
import { burrowLocale } from '../i18n/locale';
import { badRequest, forbidden } from '../lib/errors';
import type { ToolContext } from '../mcp/tools';
import { outsidersTurn } from '../runtime/person';
import type { Services } from '../services';
import { liveFindings } from './commands';
import { exploitedIds, fetchCve } from './feeds';
import { type InstalledPackage, matchInventory } from './match';
import { type Advisory, readCveRecord } from './records';
import {
  packageKey,
  softwareName,
  softwareOfImage,
  softwareOfKind,
  softwareOfPackage,
  softwareOfPlatform,
} from './software';
import { groupOf, inOrder, securityView, toFinding } from './view';
import { securityFor } from './watch';

/** How many findings the assistant reads at once: what needs the person first. */
const FINDINGS_MAX = 40;

const STATES = {
  now: 'update now',
  later: 'for a later update',
  fine: 'doesn’t affect them',
  ignored: 'ignored by the person',
} as const;

type Checked = Extract<McpToolOutput<'security_check'>, { status: 'ok' }>;
type Lookup = NonNullable<Checked['cve']>;

const arr = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? (v as Record<string, unknown>[]) : [];

/** The software a record names, with its versions as it writes them. */
function named(raw: unknown): string[] {
  const cna = (raw as { containers?: { cna?: { affected?: unknown } } })?.containers?.cna;
  return arr(cna?.affected)
    .slice(0, 12)
    .map((a) => {
      const versions = arr(a.versions)
        .slice(0, 6)
        .map((v) =>
          [
            v.status === 'unaffected' ? 'not' : '',
            v.version,
            v.lessThan ? `before ${v.lessThan}` : v.lessThanOrEqual ? `up to ${v.lessThanOrEqual}` : '',
          ]
            .filter(Boolean)
            .join(' '),
        );
      return `${[a.vendor, a.product].filter(Boolean).join(' ')}${versions.length ? `: ${versions.join('; ')}` : ''}`.slice(
        0,
        300,
      );
    });
}

/** Where software of these keys runs, whatever its version. */
async function runsWhere(
  services: Services,
  burrowId: string,
  keys: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const inventory = await securityFor(services).inventory(burrowId);
  const out = new Map<string, string>();
  const add = (key: string | undefined, name: string, version: string | null | undefined) => {
    if (key && keys.has(key))
      out.set(name, `${name} (${softwareName(key)} ${version ?? 'of an unknown version'})`);
  };
  for (const s of inventory.servers) {
    add(softwareOfPlatform(s.platform)?.key, s.name, s.osVersion);
    for (const c of s.containers) add(softwareOfImage(c.image)?.key, `${c.name} on ${s.name}`, c.version);
    const key = (p: InstalledPackage) =>
      p.vendor === 'proxmox.com' ? packageKey(p.name) : softwareOfPackage(p.name, p.vendor)?.key;
    for (const p of s.packages ?? []) add(key(p), s.name, p.version);
  }
  for (const c of inventory.services) add(softwareOfKind(c.catalogId, c.version)?.key, c.name, c.version);
  return out;
}

/** One CVE by its id: the public record, and whether an affected version runs anywhere Whombat can see. */
export async function lookUp(services: Services, burrowId: string, id: string): Promise<Lookup> {
  const watcher = securityFor(services);
  await watcher.store.load();
  const raw = await fetchCve(services, id).catch(() => null);
  const kept = watcher.store.known.get(id);
  const read = raw ? readCveRecord(raw) : null;
  const advisory: Advisory | null = read?.advisory ?? kept ?? null;
  if (!read && !kept)
    throw badRequest(
      `The public list has no ${id}, or couldn’t be read just now. Check the number; a new one can take a few hours to appear.`,
    );
  const cna = (raw as { containers?: { cna?: Record<string, unknown> } } | null)?.containers?.cna;
  const description = String(arr(cna?.descriptions)[0]?.value ?? advisory?.text ?? '').slice(0, 1500);
  const exploited = advisory?.active === true || (await exploitedIds(watcher.store)).has(id);
  const inventory = await watcher.inventory(burrowId);
  // Records name upstream software; Debian's own advisories name the packages it ships.
  const releases = new Set(['trixie', 'bookworm', 'bullseye', 'forky']);
  const lists = await watcher.lists(releases);
  const matches = matchInventory(inventory, {
    ...lists,
    known: advisory ? [advisory] : [],
    debian: lists.debian.filter((f) => f.cves.includes(id)),
  }).filter((m) => m.advisories.some((a) => a.id === id));
  const hits = matches.flatMap((m) =>
    m.targets.map((t) =>
      `${t.name}: ${m.name} ${t.installed ?? ''}${t.fixed ? `, fixed in ${t.fixed}` : ''}`.replace(
        /\s+/g,
        ' ',
      ),
    ),
  );
  const keys = new Set(advisory?.software.map((s) => s.key) ?? []);
  const affected = new Set(matches.flatMap((m) => m.targets.map((t) => t.name)));
  const runs = await runsWhere(services, burrowId, keys);
  const score = advisory?.score ?? read?.score?.score ?? null;
  return {
    id,
    title: String(cna?.title ?? advisory?.title ?? id).slice(0, 300),
    description,
    severity: severityOfScore(score),
    score,
    exploited,
    ...(advisory?.published ? { published: advisory.published } : {}),
    software: raw ? named(raw) : (advisory?.software.map((s) => softwareName(s.key)) ?? []),
    matches: hits.slice(0, 40),
    safe: [...runs]
      .filter(([name]) => !affected.has(name))
      .map(([, words]) => words)
      .slice(0, 40),
  };
}

export async function securityCheckTool(
  ctx: ToolContext,
  input: McpToolInput<'security_check'>,
): Promise<McpToolOutput<'security_check'>> {
  if (outsidersTurn(ctx.dispatch))
    throw forbidden('This work came from outside, so it can’t see how things are here.');
  const { services, burrowId } = ctx;
  const [view, rows, locale] = await Promise.all([
    securityView(services, burrowId),
    liveFindings(services.db, burrowId),
    burrowLocale(services, burrowId),
  ]);
  const cve = input.cve ? await lookUp(services, burrowId, input.cve) : undefined;
  return {
    status: 'ok',
    summary: view.readAt ? view.summary : 'Whombat hasn’t finished its first comparison yet.',
    findings: inOrder(rows)
      .slice(0, FINDINGS_MAX)
      .map((row) => {
        const f = toFinding(row, locale);
        return {
          software: f.title,
          state: f.checking ? 'being judged now' : STATES[groupOf(row)],
          severity: f.severity,
          exploited: f.exploited,
          words: f.words,
          ...(f.fix ? { fix: f.fix } : {}),
          runsOn: row.targets
            .slice(0, 20)
            .map((t) =>
              `${t.name}${t.installed ? ` ${t.installed}` : ''}${t.fixed ? `, fixed in ${t.fixed}` : ''}${t.packages?.length ? ` (packages: ${t.packages.join(', ')})` : ''}`.slice(
                0,
                400,
              ),
            ),
          advisories: f.advisories.map((a) => a.id),
        };
      }),
    ...(cve ? { cve } : {}),
    places: view.places.map((p) => ({ name: p.name, state: p.state, words: p.words })),
    note: view.note,
  };
}
