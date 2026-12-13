/**
 * The reading corner beside optional help's heading (docs/design-handoff/home-assistance/index.html, `#evening`): a
 * window at dusk, a floor lamp, books, a plant and a cup. Decorative only: it never shows whether the lamp is on, and it
 * hides at the phone's width. Its gradients get ids of their own, so two drawings on a page never share them.
 */
import { useId } from 'react';

export function EveningNook({ className }: { className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const sky = `${id}-sky`;
  const shade = `${id}-shade`;
  const light = `${id}-light`;
  return (
    <svg className={className} viewBox="0 0 360 200" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={sky} x2="0" y2="1">
          <stop stopColor="var(--face-dusty-deep)" />
          <stop offset="1" stopColor="var(--tone-3)" />
        </linearGradient>
        <linearGradient id={shade}>
          <stop stopColor="var(--plaque)" />
          <stop offset=".6" stopColor="var(--tone-1)" />
          <stop offset="1" stopColor="var(--wood-top)" />
        </linearGradient>
        <radialGradient id={light}>
          <stop stopColor="var(--plaque)" />
          <stop offset="1" stopColor="var(--plaque)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="176" cy="176" rx="162" ry="15" fill="var(--room-shade)" />
      <path d="M56 167V92a76 76 0 0 1 152 0v75" fill={`url(#${sky})`} stroke="var(--wood)" strokeWidth="9" />
      <path d="M57 123q43-39 86-5t65-9v52H57" fill="var(--face-dusty-deep)" opacity=".55" />
      <path d="M57 138q26 12 70-12t81-4v37H57" fill="var(--plaque-ink)" opacity=".46" />
      <path
        fill="var(--plaque)"
        d="M104 42a18 18 0 1 0 10 29 19 19 0 0 1-10-29M163 43l2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM74 77l1 3 4 1-4 1-1 4-1-4-4-1 4-1Z"
      />
      <g fill="var(--plaque)">
        <circle cx="181" cy="74" r="2" />
        <circle cx="112" cy="85" r="1.5" />
        <circle cx="146" cy="68" r="1.5" />
      </g>
      <path d="M132 20v132M56 98h150" fill="none" stroke="var(--wood)" strokeWidth="6" />
      <path d="M22 156h312v8l-9 10H31l-9-10" fill="var(--wood-edge)" />
      <rect x="20" y="154" width="316" height="10" rx="5" fill="var(--wood-top)" />
      <circle cx="217" cy="96" r="106" fill={`url(#${light})`} opacity=".67" />
      <g fill="var(--plaque-ok)">
        <path d="M71 141q-2-38-31-37 0 23 31 37M73 135q27 0 26-21-19-1-26 21M71 124q-22-12-10-35 16 15 10 35" />
        <path d="M73 139q-4-11-3-24m0 15 11-10" fill="none" stroke="var(--plaque-ok)" strokeWidth="3" />
      </g>
      <path d="M54 132h36l-5 21H59" fill="var(--face-skipper)" />
      <rect x="51" y="129" width="42" height="6" rx="3" fill="var(--face-skipper-deep)" />
      <path d="M218 80v69m-24 2h48" stroke="var(--plaque-ink)" strokeWidth="7" strokeLinecap="round" />
      <path d="M248 89v24" stroke="var(--wood-edge)" strokeWidth="2" />
      <circle cx="248" cy="115" r="3" fill="var(--wood-edge)" />
      <path d="M163 88l21-55q34-9 68 0l21 55Z" fill={`url(#${shade})`} />
      <ellipse cx="218" cy="88" rx="55" ry="7" fill="var(--plaque)" />
      <g fill="var(--plaque-quiet)" strokeWidth="4">
        <path d="M180 152h-73a6 6 0 0 1 0-12h73" stroke="var(--plaque-ok)" />
        <path d="M109 138h63a5 5 0 0 0 0-10h-63" stroke="var(--face-neo-deep)" />
        <path d="M176 126h-58a5 5 0 0 1 0-10h58" stroke="var(--face-dusty-deep)" />
      </g>
      <path d="M307 125q23-1 11 15l-11 3" fill="none" stroke="var(--plaque-ok)" strokeWidth="5" />
      <path d="M273 120h38v20q0 14-13 14h-12q-13 0-13-14Z" fill="var(--plaque-ok)" />
      <path d="M273 127h38m-38 6h38" stroke="var(--tone-2)" strokeWidth="3" />
      <path
        d="M289 112c-16-9 9-14-2-26m13 26c-10-8 6-9 1-18"
        fill="none"
        stroke="var(--wood-top)"
        opacity=".6"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
