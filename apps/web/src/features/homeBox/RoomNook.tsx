/**
 * The living-room drawing beside “Right now” (docs/design-handoff/home-room/index.html): a window at night, a floor
 * lamp whose glow follows the floor lamp's last reading, a chair and a plant. Decorative only: every state is in the
 * words beside it, and it hides in forced colours and at the narrowest widths. Its gradients get ids of their own, so
 * two drawings on a page never share them.
 */
import { useId } from 'react';

export function RoomNook({
  className,
  beam,
  warm: lit,
}: {
  className?: string;
  beam?: string;
  warm: boolean;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const glass = `${id}-glass`;
  const light = `${id}-light`;
  const fabric = `${id}-fabric`;
  const warm = `${id}-warm`;
  return (
    <svg className={className} viewBox="0 0 422 224" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={glass} x2="0" y2="1">
          <stop stopColor="var(--code)" />
          <stop offset="1" stopColor="var(--brand)" />
        </linearGradient>
        <linearGradient id={light} x2="0" y2="1">
          <stop stopColor="var(--status-waiting)" stopOpacity=".55" />
          <stop offset="1" stopColor="var(--status-waiting)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={fabric} x2="1" y2=".6">
          <stop stopColor="var(--tone-2)" />
          <stop offset="1" stopColor="var(--ok)" />
        </linearGradient>
        <radialGradient id={warm}>
          <stop stopColor="var(--plaque)" />
          <stop offset="1" stopColor="var(--status-waiting)" />
        </radialGradient>
      </defs>
      {/* Window, moon and roofs */}
      <path d="M206 165V57a50 50 0 0 1 100 0v108" stroke="var(--wood)" strokeWidth="8" />
      <path d="M206 165V57a50 50 0 0 1 100 0v108" fill={`url(#${glass})`} />
      <path d="M243 24a14 14 0 1 0 10 21 15 15 0 0 1-10-21" fill="var(--plaque)" />
      <path
        d="M279 38v8m-4-4h8m-59 19v5m-2.5-2.5h5m61 32v5m-2.5-2.5h5M266 22v3m-1.5-1.5h3m12 35v4m-2-2h4"
        stroke="var(--plaque)"
        strokeLinecap="round"
      />
      <path d="M206 118l23-18 25 21 19-15 33 23v36H206" fill="var(--code)" opacity=".6" />
      <path d="M269 125v6m8-6v6m-57-10v7m8-7v7" stroke="var(--status-waiting)" strokeWidth="4" />
      <path d="M256 9v157m-53-88h106m-110 87h114" stroke="var(--wood-top)" strokeWidth="5" />
      {/* Rug and floor */}
      <ellipse cx="198" cy="199" rx="190" ry="18" fill="var(--wood)" opacity=".14" />
      <ellipse cx="191" cy="199" rx="166" ry="13" stroke="var(--wood)" opacity=".41" />
      <path d="M30 181h363" stroke="var(--wood)" opacity=".35" />
      {/* Floor lamp */}
      <path className={beam} d="M85 74L9 190h224L157 74Z" fill={`url(#${light})`} />
      <ellipse cx="121" cy="195" rx="30" ry="4" fill="var(--plaque-ink)" />
      <path d="M121 22v174" stroke="var(--plaque-ink)" strokeWidth="4" strokeLinecap="round" />
      <path d="M143 74v23" stroke="var(--wood-edge)" strokeWidth="1.5" />
      <circle cx="143" cy="98" r="2.5" fill="var(--wood-edge)" />
      <circle className={beam} cx="121" cy="72" r="10" fill="var(--plaque)" />
      <path d="M84 74l15-44q22-5 44 0l15 44q-37 7-74 0" fill={lit ? `url(#${warm})` : 'var(--wood-top)'} />
      <path
        d="M101 31L89 74m20-44l-6 44m14-44l-1 44m10-44l3 44m5-44l9 44m-3-43l14 43"
        stroke="var(--wood-edge)"
        strokeWidth="1.5"
        opacity=".27"
      />
      <ellipse cx="121" cy="74" rx="37" ry="3" fill="var(--plaque-quiet)" />
      {/* Soft chair and cushion */}
      <path d="M165 175l-6 28m105-28l6 28" stroke="var(--wood-edge)" strokeWidth="7" strokeLinecap="round" />
      <rect x="162" y="89" width="103" height="95" rx="29" fill="var(--plaque-ok)" />
      <rect x="166" y="89" width="94" height="88" rx="28" fill={`url(#${fabric})`} />
      <path
        d="M168 125q42 5 88 0m-71-27q-8 16-6 50m62-50q8 16 6 50"
        stroke="var(--plaque-ok)"
        opacity=".27"
      />
      <rect x="146" y="150" width="134" height="38" rx="16" fill="var(--plaque-ok)" />
      <rect x="157" y="146" width="111" height="28" rx="11" fill={`url(#${fabric})`} />
      <path d="M185 114q19 1 34 8-4 18-11 30-22-1-36-8 10-18 13-30" fill="var(--plaque-quiet)" />
      <path
        d="M188 115l-11 30m19-29l-13 31m22-29l-14 31m23-28l-14 30"
        stroke="var(--room-wall)"
        strokeWidth="2.5"
      />
      <g fill={`url(#${fabric})`} stroke="var(--plaque-ok)" strokeWidth="1.2">
        <rect x="138" y="130" width="29" height="54" rx="14" />
        <rect x="255" y="130" width="29" height="54" rx="14" />
      </g>
      {/* Side table, books and cup */}
      <path d="M49 159l-5 34m45-34l5 34" stroke="var(--wood-edge)" strokeWidth="4" />
      <rect x="34" y="154" width="70" height="7" rx="3" fill="var(--wood)" />
      <path d="M45 150h32" stroke="var(--plaque-ok)" strokeWidth="7" />
      <path d="M40 143h33" stroke="var(--wood-top)" strokeWidth="6" />
      <path
        d="M79 140h14q1 14-7 14t-7-14m14 2q10 3-2 7"
        fill="var(--sf)"
        stroke="var(--brand)"
        strokeWidth="1.4"
      />
      {/* Rubber plant */}
      <path
        d="M336 164q4-54 21-84m-18 66q4-15 25-19m-24 6q-3-16-19-24m24 3q8-11 22-10"
        stroke="var(--plaque-ok)"
        strokeWidth="3"
      />
      <path
        d="M349 91q-3-31 23-38 5 26-23 38m-13 39q-27-4-26-31 27 3 26 31m6 11q8-28 37-21-9 25-37 21"
        fill="var(--ok)"
      />
      <path
        d="M349 108q6-23 35-20-10 21-35 20m-7-4q-23-8-20-34 25 4 20 34m-6 50q-25-3-30-24 28-2 30 24"
        fill="var(--plaque-ok)"
      />
      <path d="M314 155h47l-7 35q-16 5-33 0" fill="var(--room-wall)" />
      <path d="M318 166h39" stroke="var(--wood-edge)" strokeWidth="3" opacity=".4" />
      <rect x="311" y="152" width="53" height="9" rx="3" fill="var(--wood-top)" />
    </svg>
  );
}
