/**
 * The evening drawing beside Home's “Needs you” (docs/design-handoff/home-everywhere/driveway.js): a house, a car at its
 * charger and two trees under a night sky. Decorative only: the result and every action are in the words beside it, and
 * it goes first when the page gets narrow and in forced colours. Its gradients and shapes get ids of their own, so two
 * drawings on a page never share them.
 */
import { useId } from 'react';

export function HouseholdDriveway({ className }: { className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const sky = `${id}-sky`;
  const paint = `${id}-paint`;
  const glass = `${id}-window`;
  const tree = `${id}-tree`;
  const pane = `${id}-pane`;
  const wheel = `${id}-wheel`;
  return (
    <svg className={className} viewBox="0 0 450 246" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={sky} x2="0" y2="1">
          <stop stopColor="var(--plaque-ink)" />
          <stop offset=".58" stopColor="var(--face-dusty-deep)" />
          <stop offset="1" stopColor="var(--wood-top)" />
        </linearGradient>
        <linearGradient id={paint} x2=".2" y2="1">
          <stop stopColor="var(--tone-2)" />
          <stop offset="1" stopColor="var(--face-banjo-deep)" />
        </linearGradient>
        <linearGradient id={glass} x2=".3" y2="1">
          <stop stopColor="var(--plaque)" />
          <stop offset="1" stopColor="var(--status-waiting)" />
        </linearGradient>
        <g id={tree}>
          <path d="M0 0Q-28-15-9-67Q1-97 11-60Q26-7 0 0" fill="var(--plaque-ok)" />
          <path
            d="M0 8V-55M0-15L-9-31M0-29L9-41"
            stroke="var(--tone-2)"
            strokeOpacity=".6"
            strokeWidth="1.7"
          />
        </g>
        <g id={pane}>
          <rect
            width="29"
            height="43"
            rx="2"
            fill={`url(#${glass})`}
            stroke="var(--plaque-ink)"
            strokeWidth="4"
          />
          <path d="M0 15H29M15 0V43" stroke="var(--plaque-ink)" strokeWidth="2" />
        </g>
        <g id={wheel}>
          <circle r="19" fill="var(--plaque-ink)" />
          <circle r="11" fill="var(--tone-4)" />
          <circle r="6" fill="var(--plaque-mut)" />
          <circle r="3" fill="var(--tone-1)" />
        </g>
      </defs>
      <path d="M70 204a159 159 0 0 1 318 0" fill={`url(#${sky})`} />
      <path d="M165 78a17 17 0 1 0 16 24 18 18 0 0 1-16-24" fill="var(--plaque)" />
      <path
        d="M195 67v6m-3-3h6m14 18v5m-2.5-2.5h5m-91 22v8m-4-4h8m109-49v6m-3-3h6m-46 44v4m-2-2h4"
        stroke="var(--plaque)"
        strokeLinecap="round"
        strokeWidth="1.5"
      />
      <path d="m93 169 32-27 21 16 21-26 24 20 24-13 30 55H88" fill="var(--plaque-ink)" opacity=".55" />
      <ellipse cx="227" cy="210" rx="200" ry="16" fill="var(--wood)" opacity=".21" />
      <path d="M17 209h406" stroke="var(--wood-edge)" opacity=".55" strokeWidth="2" />
      <use href={`#${tree}`} transform="translate(78 200) scale(1.35)" />
      <use href={`#${tree}`} transform="translate(51 204) scale(.8)" />
      <path d="M216 205V110l54-60 54 60v95" fill="var(--tone-1)" />
      <path d="M324 205v-96h58v96" fill="var(--wood)" />
      <path d="M346 70V40h15v51" fill="var(--plaque-mut)" />
      <path d="m270 48 65 70h58l-54-70" fill="var(--plaque-mut)" />
      <path d="m287 55 49 55h40l-42-55Z" fill="var(--plaque-ink)" />
      <path
        d="m299 55 47 55m-35-55 45 55m-34-55 44 55m-64-37h45m-31 18h45"
        stroke="var(--tone-4)"
        opacity=".5"
      />
      <path d="m204 119 66-71 65 71" stroke="var(--plaque-ink)" strokeWidth="8" strokeLinejoin="round" />
      <use href={`#${pane}`} x="255" y="85" />
      <use href={`#${pane}`} x="281" y="149" />
      <use href={`#${pane}`} x="341" y="149" />
      <use href={`#${tree}`} transform="translate(385 200) scale(1.18)" />
      <use href={`#${tree}`} transform="translate(408 202) scale(.66)" />
      <ellipse cx="195" cy="211" rx="116" ry="10" fill="var(--plaque-ink)" opacity=".24" />
      <path
        d="M89 191q2-24 34-28l31-28q6-6 28-6h36q20 0 33 11l29 24 8 4 3 28h-13a23 23 0 0 0-46 0h-82a23 23 0 0 0-46 0H89Z"
        fill={`url(#${paint})`}
        stroke="var(--plaque-ok)"
        strokeWidth="2"
      />
      <path d="m142 161 21-22q3-4 16-4h16v26Zm59 0v-26h16q15 0 26 9l21 17Z" fill="var(--plaque-ink)" />
      <path d="m163 156 14-16m1 18 15-17m20 16 12-15" stroke="var(--tone-4)" strokeWidth="4" opacity=".34" />
      <path d="M198 162v29m-39 0h65M101 165h175" stroke="var(--plaque-ok)" strokeWidth="1.5" />
      <path d="M177 171h11m24 0h11" stroke="var(--plaque-ink)" strokeWidth="3" strokeLinecap="round" />
      <path d="m91 180 19-4 4-6-16 1Z" fill="var(--plaque)" />
      <path d="M289 177h-11l-4-7h14" fill="var(--face-skipper-deep)" />
      <use href={`#${wheel}`} x="127" y="194" />
      <use href={`#${wheel}`} x="255" y="194" />
      <path d="M314 205v-55" stroke="var(--plaque-ink)" strokeWidth="7" />
      <rect
        x="299"
        y="124"
        width="31"
        height="42"
        rx="8"
        fill="var(--plaque)"
        stroke="var(--plaque-mut)"
        strokeWidth="2"
      />
      <rect x="304" y="130" width="21" height="17" rx="4" fill="var(--plaque-ink)" />
      <path d="m316 132-6 7h8l-5 6" stroke="var(--status-working)" strokeWidth="2" />
      <path d="M318 154q26 66-18 65c-37 0-6-50-31-50" stroke="var(--plaque-ink)" strokeWidth="3.5" />
      <circle cx="269" cy="169" r="5" fill="var(--plaque-ink)" />
    </svg>
  );
}
