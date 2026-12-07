/**
 * What To do's tests do as the owner does: open the folded sections and the line of what comes up, and press an answer
 * that may be the row's main button or sit under *Choose…* or ⋯.
 */
import { within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { api, endpointUrl } from '@whombat/core/contracts';
import { burrow } from '@whombat/fixtures';

type User = ReturnType<typeof userEvent.setup>;

/** Every folded part of To do and of the line of what comes up. */
export const TODO_FOLDS = [
  'suppliers',
  'business_groups',
  'payment_groups',
  'receipt_groups',
  'invoice_groups',
  'before_start',
  'setup',
  'vat_return',
] as const;

/** Opens To do's folded sections on this browser before the app renders, as an owner who opened them once. */
export function openTodoFolds(names: readonly string[] = TODO_FOLDS, slug: string = burrow.slug) {
  localStorage.setItem(`whombat:finance-todo-open:${slug}`, JSON.stringify(names));
}

/** Presses an answer: the main button, else from *Choose…* or ⋯. */
export async function press(user: User, scope: HTMLElement, name: string | RegExp) {
  const direct = within(scope).queryByRole('button', { name });
  if (direct) return user.click(direct);
  for (const opener of scope.querySelectorAll<HTMLElement>('[data-todo-choose], [data-todo-more]')) {
    await user.click(opener);
    const item = within(scope).queryByRole('menuitem', { name });
    if (item) return user.click(item);
    await user.click(opener);
  }
  throw new Error(`no answer “${String(name)}” here`);
}

/** Opens a row's ⋯ and gives its menu. */
export async function openMore(user: User, row: HTMLElement): Promise<HTMLElement> {
  await user.click(row.querySelector('[data-todo-more]') as HTMLElement);
  return within(row).getByRole('menu');
}

/** The first business answer in a scope: a likely business's button, else the first business under *Choose…*. */
export async function firstRoute(user: User, scope: ParentNode) {
  const direct = scope.querySelector<HTMLElement>('[data-todo-action="route"]');
  if (direct) return user.click(direct);
  const choose = scope.querySelector<HTMLElement>('[data-todo-choose]');
  if (!choose) throw new Error('no business answer yet');
  await user.click(choose);
  return user.click(scope.querySelector('[role="menu"] [data-todo-action="route"]') as HTMLElement);
}

/** A row's answers in order: its main buttons, then what its ⋯ holds (opened and closed again). */
export async function answersOf(user: User, row: HTMLElement): Promise<string[]> {
  const main = [...row.querySelectorAll<HTMLElement>('button:not([data-todo-more])')].map(
    (b) => b.textContent ?? '',
  );
  const more = row.querySelector<HTMLElement>('[data-todo-more]');
  if (!more) return main;
  await user.click(more);
  const items = within(row)
    .getAllByRole('menuitem')
    .map((b) => b.textContent ?? '');
  await user.click(more);
  return [...main, ...items];
}

/** The fixture's Acme invoice, its business's first purchase: its page asks when it arrived until the owner says it. */
export const ACME = 'fds_fxacme';

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * The fixture world after the owner said when Acme's invoice arrived (until then its draft waits for that day, as a box
 * holds it), for tests about other things that book it with the rest. The answer is in before the app's first read.
 */
export function afterAcmeArrived<F extends Fetch>(fetch: F, arrivedOn = '2026-09-10'): F {
  let said: Promise<unknown> | null = null;
  const url = `http://whombat.test${endpointUrl(api.finance.dossierArrivalSet, { burrow: burrow.slug } as never)}`;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    said ??= fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dossierId: ACME, arrivedOn }),
    });
    await said;
    return fetch(input, init);
  }) as F;
}
