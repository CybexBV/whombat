/**
 * React DOM renderers: `<WhombatAvatar>` (the agent, one still `<img>`) and `<HumanAvatar>` (a person's photo, or their
 * initials).
 */
import { type CSSProperties, type ReactElement, useContext, useState } from 'react';
import { HUMAN_INITIALS_COLOR, initialsFontSize, normalizeInitials, toneFor } from './human';
import { type AvatarCrop, avatarVariant, DEFAULT_AVATAR_SIZE, type FaceState } from './index';
import { AgentLookContext } from './lookContext';
import type { AvatarLook } from './looks';
import { avatarUrl } from './urls';

export interface WhombatAvatarProps {
  /** What the agent is doing: each state is its own picture. Default `idle`. */
  state?: FaceState;
  /** Which character to draw. Default: the nearest `AgentLookProvider`'s, else Dusty. */
  look?: AvatarLook | null;
  /** Rendered width and height, px. Default 40. */
  size?: number;
  /** `auto` (default): the bust from 40px, the head from 25px, the small head at 24px and below. */
  crop?: AvatarCrop;
  /** Alt text: the agent's name (“Dusty”). Without it the avatar is decorative (`alt=""`). */
  label?: string;
  /** `alt=""` even with a label: the name is printed right next to it. */
  decorative?: boolean;
  /** Above the fold (Settings → Agent, Meet your agent): load now. Otherwise the browser loads it lazily. */
  eager?: boolean;
  /** Loading or unknown agent: an empty box of the same size, no request. */
  silhouette?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * The agent's picture: one still `<img>` on a transparent background, no border or circular crop (a parent that wants
 * a chip tints itself), explicit `width`/`height` so nothing shifts when it loads.
 */
export function WhombatAvatar({
  state = 'idle',
  look,
  size = DEFAULT_AVATAR_SIZE,
  crop = 'auto',
  label,
  decorative = false,
  eager = false,
  silhouette = false,
  className,
  style,
}: WhombatAvatarProps): ReactElement {
  const around = useContext(AgentLookContext);
  const shown = look ?? around;
  const box: CSSProperties = { display: 'block', flex: 'none', width: size, height: size, ...style };
  if (silhouette) {
    return (
      <span aria-hidden="true" className={className} style={box} data-avatar={state} data-silhouette="" />
    );
  }
  return (
    <img
      src={avatarUrl(state, size, crop, shown)}
      alt={decorative || !label ? '' : label}
      width={size}
      height={size}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      className={className}
      style={box}
      // Lets tests and the visual suite find the agent's pictures, the state and the file they show.
      data-avatar={state}
      data-look={shown}
      data-variant={avatarVariant(size, crop)}
    />
  );
}

export interface HumanAvatarProps {
  /** Two letters, e.g. "MO". Longer input is cut to two characters. */
  initials: string;
  /** Background tone, one of `HUMAN_TONES` (any CSS color works). Defaults to a stable tone for the initials. */
  tone?: string;
  /** Diameter in px. Default 40. */
  size?: number;
  /** Accessible name, e.g. "Mara Okafor". Omit when the name is shown next to the avatar. */
  label?: string;
  /**
   * Their photo (contracts CT-265 `Person.avatarUrl`, already loadable: a URL or an object URL). Drawn round over the
   * initials disc, `object-fit: cover`; the initials show while it loads and stay when it fails. Null: the initials.
   */
  src?: string | null;
  className?: string;
  style?: CSSProperties;
}

export function HumanAvatar({
  initials,
  tone,
  size = 40,
  label,
  src = null,
  className,
  style,
}: HumanAvatarProps): ReactElement {
  const text = normalizeInitials(initials);
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true };
  // Which `src` loaded or failed: a new photo starts over (its URL changes with it, CT-265).
  const [shown, setShown] = useState<{ src: string; ok: boolean } | null>(null);
  const loaded = src !== null && shown?.src === src && shown.ok;
  const failed = src !== null && shown?.src === src && !shown.ok;
  return (
    <span
      {...a11y}
      className={className}
      style={{
        position: 'relative',
        width: size,
        height: size,
        borderRadius: '50%',
        background: tone ?? toneFor(text),
        color: HUMAN_INITIALS_COLOR,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        fontWeight: 600,
        fontSize: initialsFontSize(size),
        // The mock's initials use the default line box; `1` moves the glyphs up 1px (Bricolage metrics).
        lineHeight: 'normal',
        userSelect: 'none',
        ...style,
      }}
      data-photo={src && !failed ? '' : undefined}
    >
      {/* Hidden once the photo is in (a photo with transparency must not show the letters through it). */}
      <span style={loaded ? { visibility: 'hidden' } : undefined}>{text}</span>
      {src && !failed ? (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          onLoad={() => setShown({ src, ok: true })}
          onError={() => setShown({ src, ok: false })}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            borderRadius: '50%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      ) : null}
    </span>
  );
}
