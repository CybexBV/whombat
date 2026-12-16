import { delegationAiChoice, delegationAiDraft, delegationAiMenu, withAiModel } from '@whombat/client';
import { queryHook } from '@whombat/client/react';
import type { DelegationAi, DelegationAiChoice } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Toggle } from '../../components/Toggle';
import { DELEGATION_AI_WORDS as W } from '../../i18n/clientWords';
import rt from '../chats/runtime/ChatRuntime.module.css';
import { Bolt } from '../chats/runtime/ChatRuntimeButton';
import d from './DelegationAiMenu.module.css';

/** What T3 Code runs now, asked when a menu opens (`delegations.models`). */
const useDelegationModels = queryHook(api.delegations.models);

const GAP = 8;
const WIDTH = 320;

export interface DelegationAiMenuProps {
  burrow: string;
  /** The AI chosen now. */
  current: DelegationAi | null | undefined;
  anchor: HTMLElement | null;
  onClose: (restoreFocus: boolean) => void;
  /** Done hands the choice to the caller (a prompt's editor keeps it until Save; a job sends it to T3 Code). */
  onPick: (choice: DelegationAiChoice | null) => void;
  /** The menu's title (“AI”, “Model”). */
  title: string;
  /** Where it is drawn (inside a dialog, so the dialog keeps it); default the page. */
  container?: HTMLElement | null;
}

/**
 * The small menu that chooses the AI T3 Code works with: the models T3 Code runs (first the default), the chosen
 * model's efforts, and its fast tier where it has one, in the reply box's AI popover's look so the two read alike. Done
 * hands the choice on; Escape or a click outside leaves it as it was. It opens under its button, or above it near the
 * bottom of the window.
 */
export function DelegationAiMenu({
  burrow,
  current,
  anchor,
  onClose,
  onPick,
  title,
  container,
}: DelegationAiMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const ids = { name: useId(), effort: useId(), fast: useId(), title: useId() };
  const models = useDelegationModels({ params: { burrow } }, { retry: false, staleTime: 60_000 });
  const [draft, setDraft] = useState(() => delegationAiDraft(current));
  const [place, setPlace] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  } | null>(null);
  const options = models.data?.options ?? null;
  const menu = options ? delegationAiMenu(options, draft, current) : null;

  useLayoutEffect(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    // It opens toward the middle of the window: from a button on the left rightwards, from one on the right leftwards.
    const fromLeft = r.left + r.width / 2 < window.innerWidth / 2;
    const left = Math.max(
      GAP,
      Math.min(fromLeft ? r.left : r.right - WIDTH, window.innerWidth - WIDTH - GAP),
    );
    const below = window.innerHeight - r.bottom - GAP * 2;
    const above = r.top - GAP * 2;
    setPlace(
      below >= 360 || below >= above
        ? { left, top: r.bottom + GAP, maxHeight: below }
        : { left, bottom: window.innerHeight - r.top + GAP, maxHeight: above },
    );
  }, [anchor]);

  // Focus on the chosen model once the list is there.
  const listed = !!menu;
  useEffect(() => {
    if (listed) ref.current?.querySelector<HTMLElement>('input[type="radio"]:checked')?.focus();
    else ref.current?.focus();
  }, [listed]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchor?.contains(target)) onClose(false);
    };
    const onResize = () => onClose(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (event.key !== 'Tab') return;
    // Focus stays in the menu while it is open; Escape leaves it.
    const focusable = [
      ...(ref.current?.querySelectorAll<HTMLElement>('input:checked, input:not([type="radio"]), button') ??
        []),
    ].filter((el) => !el.hasAttribute('disabled'));
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const done = () => {
    onPick(delegationAiChoice(draft, options ?? []));
    onClose(true);
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={ids.title}
      tabIndex={-1}
      className={cx(rt.popover, d.aiMenu)}
      style={
        place
          ? { left: place.left, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }
          : { left: -9999, top: 0 }
      }
      onKeyDown={onKeyDown}
      data-ai-menu=""
    >
      <div className={rt.section}>
        <div id={ids.title} className={d.aiTitle}>
          {title}
        </div>
      </div>
      {!menu ? (
        <div className={cx(rt.section, rt.hint, d.aiWait)} role="status">
          {models.data?.t3 && models.data.t3 !== 'ready'
            ? W.t3[models.data.t3]
            : models.error
              ? W.t3.unreachable
              : W.loading}
        </div>
      ) : (
        <>
          <div className={d.aiModels}>
            <fieldset className={rt.models} aria-label={W.model}>
              {[{ key: '', label: W.t3Default, provider: '' }, ...menu.models].map((m) => {
                const on = m.key === menu.selected;
                return (
                  <label key={m.key} className={cx(rt.model, on && rt.modelOn)} data-model={m.key}>
                    <input
                      type="radio"
                      className={rt.srOnly}
                      name={`${ids.name}-model`}
                      checked={on}
                      onChange={() => setDraft(withAiModel(options ?? [], draft, m.key))}
                    />
                    <span className={rt.check} aria-hidden="true">
                      {on ? '✓' : ''}
                    </span>
                    <span className={cx(rt.modelName, !m.key && d.aiDefault)}>{m.label}</span>
                    <span className={rt.modelDescription}>{m.provider}</span>
                  </label>
                );
              })}
            </fieldset>
          </div>
          {menu.efforts.length > 0 && (
            <div className={cx(rt.section, rt.effortSection)}>
              <div id={ids.effort} className={rt.label}>
                {W.effort}
              </div>
              <fieldset className={rt.efforts} aria-labelledby={ids.effort}>
                {menu.efforts.map((e) => (
                  <label key={e.value} className={cx(rt.effort, e.on && rt.effortOn)}>
                    <input
                      type="radio"
                      className={rt.srOnly}
                      name={`${ids.name}-effort`}
                      checked={e.on}
                      onChange={() => setDraft({ ...draft, effort: e.value })}
                    />
                    {e.word}
                  </label>
                ))}
              </fieldset>
            </div>
          )}
          {menu.fast !== null && (
            <div className={rt.fastRow} data-fast-row="">
              <span className={rt.fastBolt}>
                <Bolt size={16} />
              </span>
              <div className={rt.fastText}>
                <div className={rt.fastTitle}>{W.fast}</div>
                <div id={ids.fast} className={rt.fastHint}>
                  {W.fastHint}
                </div>
              </div>
              <Toggle
                className={cx(rt.switch, menu.fast && rt.switchOn)}
                checked={menu.fast}
                aria-label={W.fast}
                aria-describedby={ids.fast}
                onCheckedChange={(on) => setDraft({ ...draft, fast: on })}
              />
            </div>
          )}
        </>
      )}
      <div className={cx(rt.footer, d.aiFoot)}>
        <Button variant="secondary" size="sm" onClick={() => onClose(true)}>
          {W.cancel}
        </Button>
        <Button variant="primary" size="sm" disabled={!menu} onClick={done}>
          {W.done}
        </Button>
      </div>
    </div>,
    container ?? document.body,
  );
}
