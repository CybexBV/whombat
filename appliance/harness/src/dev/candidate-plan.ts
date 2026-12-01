/**
 * The pure parts of the maintainers' `candidate`: the next release id, which build of Beta's newest release a
 * runtime-only release reuses, what the hosted parts on production need (whombat-cloud's deploy plan, the account
 * site's commit, the contracts control speaks), the releases runbook's start and the command scopes. No I/O here:
 * candidate.ts does the work, these are unit-tested.
 */
import { compareIds, compareVersions, parseReleaseId } from '../ship/ids.ts';

const utcDay = (now: Date, sep: string) =>
  [now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate()]
    .map((n, i) => String(n).padStart(i ? 2 : 4, '0'))
    .join(sep);

/* Control and the relay: whombat-cloud's control/ and relay/ ---------------------------------------------------- */

/** The hosted parts that are folders of the private repository whombat-cloud. */
export const CLOUD_PARTS = ['control', 'relay'] as const;
export type CloudPart = (typeof CLOUD_PARTS)[number];

/** Where whombat-cloud is checked out (`WHOMBAT_CLOUD` names another place). */
export const CLOUD_CHECKOUT = '~/Code/whombat-cloud';

/** One line of whombat-cloud's `infra/hetzner/deploy.sh plan <rev>`: what a deploy of that commit does to a part. */
export interface CloudPlanPart {
  part: CloudPart;
  /**
   * `deploy`: the part's folder differs from the build that runs (or that build can't be compared); `keep`: it is the
   * same, the build stays; `same`: production already runs this commit's.
   */
  verdict: 'deploy' | 'keep' | 'same';
  /** The build that runs: its commit, or `none`. */
  live: string;
  why: string;
}

/** `deploy.sh plan`'s output (`<part> <verdict> <live> <why…>`, one line a part), both parts or an error. */
export function parseCloudPlan(out: string): CloudPlanPart[] {
  const parts: CloudPlanPart[] = [];
  for (const line of out.split('\n')) {
    const m = /^(control|relay) (deploy|keep|same) (\S+) (.+)$/.exec(line.trim());
    if (m)
      parts.push({
        part: m[1] as CloudPart,
        verdict: m[2] as CloudPlanPart['verdict'],
        live: m[3] as string,
        why: (m[4] as string).trim(),
      });
  }
  const missing = CLOUD_PARTS.filter((p) => parts.filter((x) => x.part === p).length !== 1);
  if (missing.length)
    throw new Error(
      `deploy.sh plan said nothing usable about ${missing.join(' and ')}: ${out.trim().slice(0, 300) || '(no output)'}`,
    );
  return CLOUD_PARTS.map((p) => parts.find((x) => x.part === p) as CloudPlanPart);
}

/**
 * The parts a candidate pins at the whombat-cloud commit: the ones it deploys, and the ones production already runs
 * from that commit (a run that stopped after deploying them). A part whose folder didn't change keeps its pin: the
 * pins say what production runs.
 */
export const cloudPinned = (plan: readonly CloudPlanPart[]): CloudPart[] =>
  plan.filter((p) => p.verdict !== 'keep').map((p) => p.part);

/** The contracts version Whombat's root package.json vendors (`file:vendor/whombat-contracts/<v>/…`). */
export function vendoredContracts(packageJson: string): string {
  const deps = (JSON.parse(packageJson) as { dependencies?: Record<string, string> }).dependencies ?? {};
  const m = /^file:vendor\/whombat-contracts\/(\d+\.\d+\.\d+)\//.exec(deps['@whombat/core'] ?? '');
  if (!m?.[1]) throw new Error('Whombat’s package.json has no vendored @whombat/core');
  return m[1];
}

/**
 * The next release id of today (`whombat-YYYYMMDD.N`, PI-23, ONE-04) after the ones in `existing` (built here,
 * published): boxes and the GitHub repository order `whombat-` and `whombat-dev-` ids as one family by day and number
 * (LNK-22), so N is above every id of either of today; a `whombat-dev-YYYYMMDD.N` of the same N would be the same
 * release to a box.
 */
export function nextProdId(existing: readonly string[], now: Date): string {
  const day = utcDay(now, '');
  let n = 0;
  for (const id of existing) {
    const m = /^whombat-(?:dev-)?(\d{8})\.(\d+)$/.exec(id);
    if (m?.[1] === day) n = Math.max(n, Number(m[2]));
  }
  return `whombat-${day}.${n + 1}`;
}

/** A release build kept here (~/.cache/whombat-releases/whombat-* or pve-*): its image, Whombat, host and candidate. */
export interface BuiltRelease {
  id: string;
  /** The image's environment (`prod`: the one Whombat image since ONE-02, and the Hetzner image before it). */
  env?: string | null;
  /** The DEV twin built beside it before ONE-02; null since. */
  twin: string | null;
  whombatRev: string | null;
  /** The host it runs: its own id for a host release, the reused one's for a runtime-only release. */
  host: string | null;
  /** The candidate it was built from (`ship.candidate.name`). */
  candidate: string | null;
  /** The appliance commit it was built from (`source.rev`). */
  sourceRev?: string | null;
}

/** The newest release among the Beta channel's `ids` (one family, LNK-22, ONE-04): what Beta boxes take. */
export function newestOnBeta(ids: Iterable<string>): string | null {
  let best: ReturnType<typeof parseReleaseId> = null;
  for (const id of ids) {
    const r = parseReleaseId(id);
    if (r && (!best || compareIds(r, best) > 0)) best = r;
  }
  return best?.id ?? null;
}

/**
 * Beta's newest release when it is a build of the one Whombat image here (ONE-02), and the build of its host (itself
 * for a host release): what a runtime-only release reuses. A DEV twin from before ONE-02, or a release built
 * elsewhere, has none, and the candidate builds a host release. The host's candidate pins the hub that release carries
 * (`checks.hosts-pin`, NX-152).
 */
export function betaBuilds(
  builds: readonly BuiltRelease[],
  newest: string | null,
): { on: BuiltRelease | null; host: BuiltRelease | null } {
  const on = newest ? (builds.find((b) => b.id === newest && b.env === 'prod') ?? null) : null;
  return { on, host: hostBuildFor(builds, on?.host ?? null) };
}

/** The actual host of a selected release, including when --reuse-host names a runtime-only release. */
export function hostBuildFor(builds: readonly BuiltRelease[], id: string | null): BuiltRelease | null {
  const release = builds.find((b) => b.id === id);
  return release?.host ? (builds.find((b) => b.id === release.host) ?? null) : null;
}

/** Who takes a Beta release, and when (ONE-19): the words of the runbook, the summary and the output. */
export const TAKEN_BY = 'Beta, which every Beta Whombat (Home among them) takes within the hour';

/** “control at `abc1234`, the web and the embed at Whombat `def5678`”: the hosted deploys in words. */
export function hostedWords(hosted: readonly HostedDeploy[] | undefined): string {
  if (!hosted?.length) return 'nothing hosted deployed (control, relay and the account site as they were)';
  return `deployed to production with whombat-cloud's \`deploy.sh\` (a database dump first, the previous build kept, ONE-18): ${hosted
    .map((h) => `${h.part} at \`${h.ref.slice(0, 12)}\``)
    .join(', ')}`;
}

/** The releases runbook's start, when a candidate finds none (whombat-ops runbooks/appliance/releases.md). */
export const RELEASES_RUNBOOK_HEAD = `# Releases

What each candidate put in Beta and on production, newest last (written by \`candidate\`; ONE-19). Production gets a
release only with \`promote <id> --yes\`, on John's word (shipping.md).
`;

/** The releases runbook with one more section, at its end (the newest last). */
export function appendSection(md: string, section: string): string {
  return `${md.replace(/\n*$/, '\n')}\n${section.trim()}\n`;
}

/** The environment the Beta publish needs: the publisher's clone of whombat-releases and its token. */
export const RELEASES_DIR_ENV = 'WHOMBAT_RELEASES_DIR';
export const RELEASES_TOKEN_ENV = 'WHOMBAT_RELEASES_TOKEN';

/**
 * Where a candidate's release goes (ONE-19): the Beta channel of the GitHub repository, through the publisher's clone
 * and token from the environment. A missing one is an error before anything starts: every box reads only that
 * repository (LNK-50, ONE-02).
 */
export function releasesTarget(env: Readonly<Record<string, string | undefined>>): { dir: string } {
  const dir = env[RELEASES_DIR_ENV];
  if (!dir || !env[RELEASES_TOKEN_ENV])
    throw new Error(
      `the release goes to Beta, on GitHub: it needs ${RELEASES_DIR_ENV} (the publisher's clone of whombat-releases) and ${RELEASES_TOKEN_ENV} (its token); whombat-ops bin/candidate reads both from ~/.config/whombat/releases.env`,
    );
  return { dir };
}

/**
 * The candidate freeze: while the file exists, a candidate refuses to run (a dry run still does). Someone sets it with
 * `candidate --freeze "<why>"` when nothing may reach Beta for a while (the key ceremony, a move), and lifts it with
 * `rm`.
 */
export const FREEZE_ENV = 'WHOMBAT_CANDIDATE_FREEZE';
export const freezeFile = (env: Readonly<Record<string, string | undefined>>, home: string) =>
  env[FREEZE_ENV] || `${home}/.config/whombat/candidate-freeze`;

/** What a frozen candidate says: why (the file's first line), and how to lift it. */
export function freezeMessage(file: string, contents: string): string {
  const why = contents.split('\n')[0]?.trim() || 'no reason given';
  return `candidates are frozen (${why}): nothing goes to Beta until it is lifted, with: rm ${file}`;
}

/** `tufrepo gh-publish`'s arguments: the release directory into the Beta channel (`development`, LNK-24, ONE-03). */
export function githubPublishArgs(releasesDir: string, releaseDir: string): string[] {
  return ['gh-publish', '--dir', releasesDir, '--release-dir', releaseDir];
}

/**
 * The MemoryHigh of the user scope a command of the candidate runs in (lib/proc.ts `memoryHigh`): the dentries and
 * page cache it leaves (tar of the stack's home, git's and nix's fetches, pnpm's store, ship's builds) are reclaimed
 * there rather than kept until the host runs short, pinning ZFS ARC metadata on the build machine. Each cap is above what the
 * command needs itself (2026-10-22: nix evaluating checks.runtime-pin 1.5 GiB, a NixOS system 1.7 GiB, pnpm install
 * 0.4 GiB; ship evaluates two systems side by side). Null for what works elsewhere: docker exec in its container,
 * systemctl in its unit, dev/status. WB_MEMORY_HIGH_FILES, _BUILD and _SHIP override the caps;
 * WB_MEMORY_SCOPE=0 runs every command as it is.
 */
export function memoryHighFor(cmd: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const name = cmd.split('/').at(-1) ?? cmd;
  if (name === 'tar' || name === 'git') return env.WB_MEMORY_HIGH_FILES || '1G';
  if (['nix', 'pnpm', 'node', 'sign-agents'].includes(name)) return env.WB_MEMORY_HIGH_BUILD || '4G';
  if (name === 'ship') return env.WB_MEMORY_HIGH_SHIP || '8G';
  return null;
}

/* The hosted parts on production (ONE-01, ONE-18, ONE-19) ------------------------------------------------------- */

/** What whombat-cloud's `infra/hetzner/deploy.sh` deploys, in the order a candidate deploys them. */
export type HostedPart = 'control' | 'relay' | 'web' | 'embed';

export interface HostedDeploy {
  part: HostedPart;
  /** The commit deployed: whombat-cloud's for control and the relay, Whombat's for the web and the embed. */
  ref: string;
  why: string;
}

/**
 * The Whombat paths the hosted web and embed are built from: the account site, the widget, the shared packages and the
 * workspace's lockfile. A Whombat commit that moved none of them since the deployed one needs no web deploy.
 */
export const WEB_PATHS = [
  'apps/web',
  'apps/widget',
  'packages',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'patches',
] as const;

/**
 * The Whombat commit production's account site was built from: `version.json`'s `build` (`<version>+<7-character
 * commit>`, apps/web/version-file.ts), or null when it says none.
 */
export function webBuildCommit(versionJson: string | null): string | null {
  if (!versionJson) return null;
  try {
    const build = (JSON.parse(versionJson) as { build?: unknown }).build;
    const m = typeof build === 'string' ? /\+([0-9a-f]{7,40})$/.exec(build) : null;
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether the account site (and its embed) go to production with this candidate: `deployed` is the commit production's
 * web was built from (null: unknown), `changed` whether {@link WEB_PATHS} differ between it and `rev` (null: that commit
 * isn't in the checkout here). Unknown is a deploy: the hosted web must speak what the release does.
 */
export function webDecision(o: { deployed: string | null; rev: string; changed: boolean | null }): {
  deploy: boolean;
  why: string;
} {
  if (!o.deployed) return { deploy: true, why: "production's account site names no Whombat commit" };
  if (o.rev.startsWith(o.deployed))
    return { deploy: false, why: `production's account site is Whombat ${o.deployed}` };
  if (o.changed === null)
    return { deploy: true, why: `production's account site is Whombat ${o.deployed}, unknown here` };
  return o.changed
    ? { deploy: true, why: `the account site changed since Whombat ${o.deployed}, production's` }
    : { deploy: false, why: `the account site is the same as at Whombat ${o.deployed}, production's` };
}

/**
 * The hosted deploys of a candidate, in order (control first: P's rule that control speaks the new contracts with or
 * before the account site): with `--cloud`, control and the relay when `deploy.sh plan` says their folder changed
 * since the build that runs ({@link CloudPlanPart}); the web and the embed when {@link webDecision} says so. `done`
 * (rel-<version>/hosted.json) are the ones a stopped run already deployed.
 */
export function hostedPlan(o: {
  cloud: { rev: string; plan: readonly CloudPlanPart[] } | null;
  whombatRev: string;
  web: { deploy: boolean; why: string };
  done?: readonly HostedDeploy[];
}): HostedDeploy[] {
  const cloud = o.cloud;
  const all: HostedDeploy[] = [
    ...(cloud
      ? CLOUD_PARTS.flatMap((part) => {
          const p = cloud.plan.find((x) => x.part === part);
          return p?.verdict === 'deploy' ? [{ part, ref: cloud.rev, why: p.why }] : [];
        })
      : []),
    ...(o.web.deploy
      ? (['web', 'embed'] as const).map((part) => ({ part, ref: o.whombatRev, why: o.web.why }))
      : []),
  ];
  return all.filter((h) => !o.done?.some((d) => d.part === h.part && d.ref === h.ref));
}

/** `deploy.sh`'s arguments for one hosted part: the component and the full commit. */
export function deployArgs(h: HostedDeploy): string[] {
  return [h.part, h.ref];
}

/**
 * Whether control speaks what a candidate needs (R2 A11): the contracts of its Whombat commit, which the release's
 * runtime and the account site are built from. Control must be at least that version, or the site's and the boxes'
 * requests it doesn't know are refused (a 4.8.0 site's promotion code at a 4.7.0 control). `control` is the version of
 * the control that will answer: the `--cloud` commit's when control is deployed from it, or the one production runs
 * (`/v1/health`); null is unknown, which is refused too. Null back: it speaks it.
 */
export function controlSpeaks(o: { needed: string; control: string | null; from: string }): string | null {
  if (o.control && compareVersions(o.control, o.needed) >= 0) return null;
  const has = o.control ? `speaks contracts ${o.control}` : 'says no contracts version';
  return `${o.from} ${has}, older than the ${o.needed} this release and the account site are built with: nothing is deployed or published before control is (candidate --cloud <a whombat-cloud commit whose control vendors contracts ${o.needed} or later>)`;
}

/** The contracts version production control's `/v1/health` says it speaks, or null. */
export function healthContracts(json: string | null): string | null {
  if (!json) return null;
  try {
    const c = (JSON.parse(json) as { contracts?: unknown }).contracts;
    return typeof c === 'string' && /^\d+\.\d+\.\d+/.test(c) ? c : null;
  } catch {
    return null;
  }
}
