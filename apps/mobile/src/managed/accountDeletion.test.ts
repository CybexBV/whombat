/**
 * Deleting the account from the phone: only the account's own email, typed by the person, sends the request, once; a
 * refusal says why and runs nothing after it; a deletion runs the app's own sign-out only after control said yes. The
 * Whombat app keeps its words; Whombat Home's say the account goes from both apps and the homes stay, in English and
 * Dutch, with no assistant's tip.
 */
import { ControlError, managedCopyText } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { confirmsEmail, deleteAccountWords, deleteConfirmedAccount } from './accountDeletion';

const EMAIL = 'mara@burrowhq.example';

function control(answer: () => Promise<void> = async () => {}) {
  return { deleteAccount: vi.fn(answer) };
}

describe('confirming with the account’s email', () => {
  it('takes the same address in any case, with spaces around it', () => {
    expect(confirmsEmail('  Mara@BurrowHQ.example ', EMAIL)).toBe(true);
    expect(confirmsEmail('mara@burrowhq.exampl', EMAIL)).toBe(false);
    expect(confirmsEmail('', EMAIL)).toBe(false);
    expect(confirmsEmail('', '')).toBe(false);
  });
});

describe('deleting a confirmed account', () => {
  const words = deleteAccountWords('en', 'home');

  it('sends nothing and runs nothing when the typed email isn’t the account’s', async () => {
    const c = control();
    const afterDelete = vi.fn();
    const said = await deleteConfirmedAccount({
      control: c,
      email: EMAIL,
      typed: 'someone@burrowhq.example',
      words,
      afterDelete,
    });
    expect(said).toBe(words.errors.email_mismatch);
    expect(c.deleteAccount).not.toHaveBeenCalled();
    expect(afterDelete).not.toHaveBeenCalled();
  });

  it.each([
    ['org_has_devices', 'org_has_devices'],
    ['subscription_live', 'subscription_live'],
    ['email_mismatch', 'email_mismatch'],
    ['unavailable', 'unavailable'],
    ['rate_limited', 'failed'],
  ] as const)('says a refusal (%s) and signs nothing out', async (code, key) => {
    const c = control(async () => {
      throw new ControlError(code, 'refused');
    });
    const afterDelete = vi.fn();
    const said = await deleteConfirmedAccount({ control: c, email: EMAIL, typed: EMAIL, words, afterDelete });
    expect(said).toBe(words.errors[key]);
    expect(c.deleteAccount).toHaveBeenCalledTimes(1);
    expect(afterDelete).not.toHaveBeenCalled();
  });

  it('signs out with the app’s own sign-out only once control deleted it', async () => {
    const order: string[] = [];
    const c = control(async () => {
      order.push('deleted');
    });
    const said = await deleteConfirmedAccount({
      control: c,
      email: EMAIL,
      typed: ` ${EMAIL.toUpperCase()} `,
      words,
      afterDelete: async () => {
        order.push('signed out');
      },
    });
    expect(said).toBeNull();
    // What the person typed is the confirmation control checks, without the spaces around it.
    expect(c.deleteAccount).toHaveBeenCalledWith(EMAIL.toUpperCase());
    expect(order).toEqual(['deleted', 'signed out']);
  });
});

describe('the words', () => {
  it('keeps the Whombat app’s own', () => {
    const shared = managedCopyText('en').account;
    const w = deleteAccountWords('en', 'whombat');
    expect(w).toMatchObject({ sub: shared.sub, tip: shared.tip, entry: shared.deleteEntry });
    expect(w.errors).toEqual(shared.errors);
    expect(w.deletedItems).toHaveLength(3);
  });

  it.each(['en', 'nl'])(
    'says in Whombat Home (%s) that it goes from both apps and the homes stay',
    (locale) => {
      const whombat = deleteAccountWords(locale, 'whombat');
      const home = deleteAccountWords(locale, 'home');
      expect(home.sub).toContain('Whombat Home');
      expect(home.sub).not.toBe(whombat.sub);
      expect(home.tip).toBeUndefined();
      expect(home.keptItems[0]).toMatch(locale === 'nl' ? /huizen/ : /homes/);
      expect(home.keptItems).toEqual(expect.arrayContaining([...whombat.keptItems]));
      expect(home.done).toMatch(locale === 'nl' ? /huizen/ : /homes/);
      for (const key of ['org_has_devices', 'subscription_live'] as const) {
        expect(home.errors[key]).toContain('Whombat Link');
        expect(home.errors[key]).not.toBe(whombat.errors[key]);
      }
      expect(home.errors.email_mismatch).toBe(whombat.errors.email_mismatch);
    },
  );

  it('has Dutch of its own', () => {
    const en = deleteAccountWords('en', 'home');
    const nl = deleteAccountWords('nl', 'home');
    expect(nl.sub).not.toBe(en.sub);
    expect(nl.done).not.toBe(en.done);
    expect(nl.deletedItems).not.toEqual(en.deletedItems);
  });
});
