/**
 * The migration wizard's pictures: drawn here as SVG and small HTML mock-ups, coloured only through the theme's CSS
 * variables so they read the same in light and dark. Every picture repeats what the words beside it already say, so
 * each is hidden from screen readers.
 */
import type {
  CleanupDomainEntry,
  CleanupHoldEntry,
  MigrationBoxPlan,
  MigrationKeyAction,
} from '@whombat/client/managed';
import {
  Archive,
  ArrowRight,
  Briefcase,
  Check,
  Fingerprint,
  Globe,
  HardDrive,
  House,
  KeyRound,
  Link2,
  Lock,
  Mail,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import s from './MigrationVisuals.module.css';

/** The one address everything moves to; a domain, not copy. */
export const APP_DOMAIN = 'app.whombat.com';
/** The old addresses the "before" picture scatters; example domains, not copy. */
const OLD_DOMAINS = ['work.whombat.app', 'home.whombat.app', 'whombat.app'] as const;

/* ───────────────────────────── Step 1: before and now ───────────────────────────── */

/** Three browser windows on three addresses, each with its own key, their dotted paths tangled. */
function BeforeArt() {
  const windows = [
    { x: 14, y: 16, rot: -5, tone: 'var(--tone-1)', domain: OLD_DOMAINS[0] },
    { x: 116, y: 34, rot: 4, tone: 'var(--tone-3)', domain: OLD_DOMAINS[1] },
    { x: 46, y: 78, rot: -1.5, tone: 'var(--tone-4)', domain: OLD_DOMAINS[2] },
  ];
  return (
    <svg className={s.art} viewBox="0 0 280 184" aria-hidden="true" focusable="false">
      {/* Tangled dotted paths from each window to its own key at the bottom. */}
      <g className={s.artTangle} fill="none" strokeWidth="1.4" strokeDasharray="3 4" strokeLinecap="round">
        <path d="M60 76 C 30 120, 210 110, 232 162" />
        <path d="M200 96 C 240 140, 60 120, 122 168" />
        <path d="M110 150 C 140 190, 20 150, 40 170" />
      </g>
      {windows.map((w) => (
        <g key={w.domain} transform={`rotate(${w.rot} ${w.x + 75} ${w.y + 40})`}>
          <rect x={w.x} y={w.y} width="150" height="80" rx="9" className={s.artWindow} strokeWidth="1" />
          <path d={`M${w.x} ${w.y + 20} H${w.x + 150}`} className={s.artLine} strokeWidth="1" />
          <circle cx={w.x + 11} cy={w.y + 10} r="2.4" className={s.artDot} />
          <circle cx={w.x + 19} cy={w.y + 10} r="2.4" className={s.artDot} />
          <circle cx={w.x + 27} cy={w.y + 10} r="2.4" className={s.artDot} />
          <text x={w.x + 36} y={w.y + 13} className={s.artDomain}>
            {w.domain}
          </text>
          <rect x={w.x + 14} y={w.y + 32} width="76" height="6" rx="3" className={s.artBar} />
          <rect x={w.x + 14} y={w.y + 46} width="54" height="6" rx="3" className={s.artBar} />
          <rect x={w.x + 14} y={w.y + 60} width="64" height="6" rx="3" className={s.artBar} />
          {/* A key badge of its own colour on every window. */}
          <circle cx={w.x + 128} cy={w.y + 48} r="11" fill={w.tone} />
          <KeyRound x={w.x + 121} y={w.y + 41} size={14} className={s.artKeyInk} strokeWidth={2} />
        </g>
      ))}
      {/* Three mismatched keys, loose. */}
      {[
        { x: 222, y: 154, tone: 'var(--tone-1)' },
        { x: 112, y: 160, tone: 'var(--tone-3)' },
        { x: 30, y: 162, tone: 'var(--tone-4)' },
      ].map((k) => (
        <g key={k.x}>
          <circle cx={k.x + 10} cy={k.y + 10} r="10" fill={k.tone} />
          <KeyRound x={k.x + 3} y={k.y + 3} size={14} className={s.artKeyInk} strokeWidth={2} />
        </g>
      ))}
    </svg>
  );
}

/** One window on app.whombat.com: email in, one key, solid lines out to every Whombat. */
function NowArt() {
  const nodes = [
    { cx: 70, icon: Briefcase },
    { cx: 140, icon: House },
    { cx: 210, icon: Archive },
  ];
  return (
    <svg className={s.art} viewBox="0 0 280 184" aria-hidden="true" focusable="false">
      <rect x="16" y="8" width="248" height="168" rx="12" className={s.artWindowNow} strokeWidth="1" />
      <path d="M16 30 H264" className={s.artLine} strokeWidth="1" />
      <circle cx="28" cy="19" r="2.6" className={s.artDot} />
      <circle cx="37" cy="19" r="2.6" className={s.artDot} />
      <circle cx="46" cy="19" r="2.6" className={s.artDot} />
      <rect x="86" y="12" width="108" height="14" rx="7" className={s.artUrl} />
      <Lock x={92} y={14.5} size={9} className={s.artOkInk} strokeWidth={2.4} />
      <text x="104" y="22.5" className={s.artDomainNow}>
        {APP_DOMAIN}
      </text>
      {/* Email magic link. */}
      <rect x="96" y="40" width="88" height="20" rx="10" className={s.artMail} strokeWidth="1" />
      <Mail x={104} y={44} size={12} className={s.artBrandInk} strokeWidth={2} />
      <rect x="121" y="47.5" width="54" height="5" rx="2.5" className={s.artBar} />
      <path d="M140 60 V74" className={s.artFlow} strokeWidth="1.6" strokeLinecap="round" />
      {/* The one key, glowing. */}
      <circle cx="140" cy="94" r="26" className={s.artGlow} />
      <circle cx="140" cy="94" r="18" className={s.artKeyNode} />
      <KeyRound x={130} y={84} size={20} className={s.artOnSolid} strokeWidth={2} />
      {/* Solid lines fanning out to each Whombat. */}
      <g className={s.artFan} fill="none" strokeWidth="1.6" strokeLinecap="round">
        {nodes.map((n) => (
          <path key={n.cx} d={`M140 112 C 140 128, ${n.cx} 128, ${n.cx} 140`} />
        ))}
      </g>
      {nodes.map((n) => (
        <g key={n.cx}>
          <circle cx={n.cx} cy="152" r="13" className={s.artNode} strokeWidth="1.2" />
          <n.icon x={n.cx - 7} y={145} size={14} className={s.artOkInk} strokeWidth={2} />
        </g>
      ))}
    </svg>
  );
}

export interface BeforeNowWords {
  beforeLabel: string;
  beforeTitle: string;
  beforeCaption: string;
  afterLabel: string;
  afterTitle: string;
  afterCaption: string;
}

/** Step 1's centrepiece: the scattered "before" beside the one "now", an arrow between them. */
export function BeforeNowDiagram({ words }: { words: BeforeNowWords }) {
  return (
    <div className={s.compare} data-testid="migration-before-now">
      <figure className={cx(s.compareCard, s.compareBefore)}>
        <span className={s.compareLabel}>{words.beforeLabel}</span>
        <div className={s.artFrame}>
          <BeforeArt />
        </div>
        <figcaption className={s.compareText}>
          <strong className={s.compareTitle}>{words.beforeTitle}</strong>
          <span className={s.compareCaption}>{words.beforeCaption}</span>
        </figcaption>
      </figure>
      <div className={s.compareArrow} aria-hidden="true">
        <span className={s.compareArrowDisc}>
          <Icon icon={ArrowRight} size={18} />
        </span>
      </div>
      <figure className={cx(s.compareCard, s.compareNow)}>
        <span className={cx(s.compareLabel, s.compareLabelNow)}>{words.afterLabel}</span>
        <div className={s.artFrame}>
          <NowArt />
        </div>
        <figcaption className={s.compareText}>
          <strong className={s.compareTitle}>{words.afterTitle}</strong>
          <span className={s.compareCaption}>{words.afterCaption}</span>
        </figcaption>
      </figure>
    </div>
  );
}

/* ───────────────────────────── Step 2: your one key ───────────────────────────── */

const ACTION_ICON = { reuse: Check, adopt: Sparkles, create: Plus } as const;

/** The key as a card in a wallet, wired to the three places it opens. */
export function KeyVaultHero({
  action,
  domain,
  name,
  email,
  scopes,
}: {
  action: MigrationKeyAction;
  domain: string;
  name: string;
  email: string;
  scopes: { web: string; mobile: string; backups: string };
}) {
  const tiles = [
    { id: 'web', icon: Globe, label: scopes.web },
    { id: 'mobile', icon: Smartphone, label: scopes.mobile },
    { id: 'backups', icon: HardDrive, label: scopes.backups },
  ] as const;
  return (
    <div className={s.vault} data-testid="migration-key-vault" data-action={action}>
      <div className={s.vaultCard} data-action={action}>
        <svg className={s.vaultPattern} viewBox="0 0 320 180" aria-hidden="true" focusable="false">
          <circle cx="300" cy="-10" r="120" />
          <circle cx="300" cy="-10" r="86" />
          <circle cx="300" cy="-10" r="52" />
        </svg>
        <div className={s.vaultTop}>
          <span className={s.vaultEmblem} aria-hidden="true">
            <Icon icon={Fingerprint} size={26} />
          </span>
          <span className={s.vaultAction} data-action={action} aria-hidden="true">
            <Icon icon={ACTION_ICON[action]} size={14} />
          </span>
        </div>
        <div className={s.vaultBody}>
          <span className={s.vaultDomain}>
            <Icon icon={Lock} size={12} />
            {domain}
          </span>
          <strong className={s.vaultName}>{name}</strong>
          {email ? <span className={s.vaultEmail}>{email}</span> : null}
        </div>
        <svg className={s.vaultContactless} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M8 8.5a5 5 0 0 1 0 7" />
          <path d="M11.5 6a8.5 8.5 0 0 1 0 12" />
          <path d="M15 3.5a12 12 0 0 1 0 17" />
        </svg>
      </div>
      <svg
        className={s.vaultWires}
        viewBox="0 0 300 44"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M150 0 C 150 22, 50 22, 50 44" vectorEffect="non-scaling-stroke" />
        <path d="M150 0 V44" vectorEffect="non-scaling-stroke" />
        <path d="M150 0 C 150 22, 250 22, 250 44" vectorEffect="non-scaling-stroke" />
      </svg>
      <ul className={s.scopes}>
        {tiles.map((t) => (
          <li key={t.id} className={s.scope} data-testid={`migration-scope-${t.id}`}>
            <span className={s.scopeIcon} aria-hidden="true">
              <Icon icon={t.icon} size={18} />
            </span>
            <span className={s.scopeLabel}>{t.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ───────────────────────────── Step 3: where each Whombat stands ───────────────────────────── */

/** Connected → one key → backups → clean: where a Whombat is on the way, and whether it is waiting on something. */
export function boxStage(box: Pick<MigrationBoxPlan, 'status' | 'enrolled' | 'hasUnifiedKey'>): {
  reached: number;
  held: boolean;
} {
  switch (box.status) {
    case 'done':
      return { reached: 4, held: false };
    case 'ready_to_retire':
      return { reached: 3, held: false };
    case 'backups_pending':
      return { reached: 2, held: false };
    case 'open':
      return { reached: 1, held: false };
    case 'locked':
      return { reached: 0, held: false };
    case 'needs_update':
      return { reached: box.hasUnifiedKey ? 3 : 1, held: true };
    case 'offline':
      return { reached: !box.enrolled ? 0 : box.hasUnifiedKey ? 2 : 1, held: true };
  }
}

const STAGES = [
  { id: 'connect', icon: Link2 },
  { id: 'key', icon: KeyRound },
  { id: 'backups', icon: ShieldCheck },
  { id: 'clean', icon: Sparkles },
] as const;

/** A Whombat's four stages as a small track: done ones filled, the next one ringed, a held one quiet. */
export function BoxStageTrack({
  box,
  labels,
}: {
  box: Pick<MigrationBoxPlan, 'status' | 'enrolled' | 'hasUnifiedKey'>;
  labels?: { connect: string; key: string; backups: string; clean: string };
}) {
  const { reached, held } = boxStage(box);
  return (
    <ol
      className={s.track}
      aria-hidden="true"
      data-testid="migration-box-track"
      data-reached={reached}
      data-held={held || undefined}
    >
      {STAGES.map((stage, i) => {
        const state = i < reached ? 'done' : i === reached ? (held ? 'held' : 'next') : 'todo';
        return (
          <li key={stage.id} className={s.trackStage} data-state={state} data-stage={stage.id}>
            <span className={s.trackDot}>
              <Icon icon={state === 'done' ? Check : stage.icon} size={12} />
            </span>
            {labels ? <span className={s.trackLabel}>{labels[stage.id]}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

/* ───────────────────────────── Step 4: tidy up ───────────────────────────── */

/** A calm seal for "you're all set": a check in a ring, a few rays. */
export function CompletionSeal() {
  return (
    <svg className={s.seal} viewBox="0 0 72 72" aria-hidden="true" focusable="false">
      <g className={s.sealRays} strokeWidth="2" strokeLinecap="round">
        {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
          <path key={deg} d="M36 3 V9" transform={`rotate(${deg} 36 36)`} />
        ))}
      </g>
      <circle cx="36" cy="36" r="22" className={s.sealDisc} />
      <path
        d="M26 36.5 L33 43.5 L46.5 29.5"
        className={s.sealCheck}
        strokeWidth="3.2"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * A password manager's window as the guide's picture: the search for whombat.app, the active key marked keep, the
 * ones that can go marked with a bin, the held ones with a shield.
 */
export function PasswordManagerPreview({
  manager,
  managerName,
  keepName,
  safe,
  held,
}: {
  manager: '1password' | 'apple' | 'google';
  managerName: string;
  keepName: string;
  safe: readonly CleanupDomainEntry[];
  held: readonly CleanupHoldEntry[];
}) {
  const deleteRows = safe.slice(0, 3).map((e) => e.domain);
  const heldRows = held.slice(0, 3).map((e) => e.domain);
  return (
    <div className={s.pm} data-manager={manager} aria-hidden="true" data-testid="migration-pm-preview">
      <div className={s.pmBar}>
        <span className={s.pmDots}>
          <i />
          <i />
          <i />
        </span>
        <span className={s.pmTitle}>{managerName}</span>
      </div>
      <div className={s.pmSearch}>
        <Icon icon={Search} size={13} />
        <span>whombat</span>
        <span className={s.pmCaret} />
      </div>
      <ul className={s.pmList}>
        <li className={s.pmRow} data-kind="keep">
          <span className={s.pmIcon}>
            <Icon icon={KeyRound} size={13} />
          </span>
          <span className={s.pmRowText}>
            <span className={s.pmRowName}>{keepName}</span>
            <span className={s.pmRowDomain}>{APP_DOMAIN}</span>
          </span>
          <span className={s.pmMark} data-kind="keep">
            <Icon icon={ShieldCheck} size={14} />
          </span>
        </li>
        {heldRows.map((d) => (
          <li key={`held-${d}`} className={s.pmRow} data-kind="held">
            <span className={s.pmIcon}>
              <Icon icon={KeyRound} size={13} />
            </span>
            <span className={s.pmRowText}>
              <span className={s.pmRowDomain}>{d}</span>
            </span>
            <span className={s.pmMark} data-kind="held">
              <Icon icon={Shield} size={14} />
            </span>
          </li>
        ))}
        {deleteRows.map((d) => (
          <li key={`del-${d}`} className={s.pmRow} data-kind="delete">
            <span className={s.pmIcon}>
              <Icon icon={KeyRound} size={13} />
            </span>
            <span className={s.pmRowText}>
              <span className={s.pmRowDomain}>{d}</span>
            </span>
            <span className={s.pmMark} data-kind="delete">
              <Icon icon={Trash2} size={14} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
