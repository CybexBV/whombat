/**
 * A Finance question under the assistant's message in Chat, over the demo world's made-up businesses: the documents
 * addressed to one person as To do's “Which business?” card, with each document (opening its original) and the
 * businesses as answers; a press sends the group's answer, and the card turns answered with the documents still there.
 * A question To do no longer holds is answered from the start. Words from the phone's own catalog.
 */
import type { FinanceQuestionCard } from '@whombat/core';
import { groupEntryKey } from '@whombat/core/finance';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { DEMO_ADDRESSEE_GROUP, DEMO_HOLDING } from '../../fixtures/finance';
import { mobileTranslator } from '../../i18n';
import { renderOnPhone } from '../../test/render';
import { FinanceQuestionChatCard } from './FinanceQuestionChatCard';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// Whether the phone shows Finance is `financePhoneOn`'s (its own tests); here it does.
vi.mock('../../data/usePhoneFinance', () => ({ usePhoneFinance: () => true }));
vi.mock('./FinanceScreen', () => ({ openFinanceWeb: vi.fn() }));
const notices = vi.hoisted(() => ({ shown: [] as string[], failed: [] as string[] }));
vi.mock('../feedback', () => ({
  showNotice: (text: string) => notices.shown.push(text),
  showFailure: (text: string) => notices.failed.push(text),
  showHeldBack: vi.fn(),
  errorText: (error: unknown) => String(error),
}));
// The demo world has no files to stream: the original asked for is what counts.
const originals = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock('./useOpenFinanceDocument', () => ({
  useOpenFinanceDocument: () => ({
    opening: null,
    open: (document: { id: string }) => originals.opened.push(document.id),
  }),
}));

const { t, tp } = mobileTranslator('en');

afterEach(() => {
  vi.unstubAllEnvs();
  notices.shown.length = 0;
  notices.failed.length = 0;
  originals.opened.length = 0;
});

const groupQuestion: FinanceQuestionCard = {
  kind: 'finance_question',
  entry: groupEntryKey({ key: DEMO_ADDRESSEE_GROUP.key }),
  dossierIds: [...DEMO_ADDRESSEE_GROUP.dossierIds],
};

async function draw(card: FinanceQuestionCard) {
  vi.stubEnv('EXPO_PUBLIC_WHOMBAT_FINANCE', '1');
  const posted: { url: string; body: unknown }[] = [];
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <FinanceQuestionChatCard card={card} />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      open: true,
      onRequest: (url, init) => {
        if (init?.method === 'POST') posted.push({ url, body: JSON.parse(String(init.body ?? 'null')) });
      },
    },
  );
  const settle = async () => {
    await phone.settle();
    await phone.settle();
  };
  await settle();
  const labels = () => phone.buttons().map((b) => b.label);
  const press = async (match: (label: string) => boolean) => {
    const found = phone.buttons().find((b) => match(b.label));
    if (!found) throw new Error(`no button among ${labels().join(', ')}`);
    await found.press();
    await settle();
  };
  return { phone, labels, press, posted };
}

describe('a Finance question in Chat on the phone', () => {
  it('shows the group with its documents and To do’s answers, and a press answers it', async () => {
    const { phone, labels, press, posted } = await draw(groupQuestion);
    const texts = phone.texts();
    expect(texts).toContain(t('finance.kind.which'));
    expect(texts).toContain(t('finance.group.addressee', { name: 'Mara Okafor' }));
    expect(texts).toContain(tp('finance.group.ask', 3, { n: 3 }));
    // Each document by who it is from, with its amount.
    expect(texts.filter((text) => text === 'Voorbeeld Energie B.V.')).toHaveLength(2);
    expect(texts).toContain('Example Internet B.V.');
    expect(texts).toContain('€49.95');
    // To do's own answers: the businesses and Private.
    expect(labels()).toEqual(expect.arrayContaining(['Voorbeeld Holding', 'Example Trading']));
    expect(labels()).toContain(t('finance.which.private'));

    // A document opens its original.
    await press((label) => label.startsWith('Example Internet B.V.'));
    expect(originals.opened).toEqual(['fdc_demonet']);

    await press((label) => label === 'Voorbeeld Holding');
    const sent = posted.find((p) => p.url.includes('/finance/dossiers/answer-group'))?.body as
      | { key: string; answer: unknown; dossiers: { id: string }[] }
      | undefined;
    expect(sent?.key).toBe(DEMO_ADDRESSEE_GROUP.key);
    expect(sent?.answer).toEqual({ to: 'business', administrationId: DEMO_HOLDING });
    expect(sent?.dossiers.map((d) => d.id)).toEqual([...DEMO_ADDRESSEE_GROUP.dossierIds]);
    expect(notices.shown).toEqual([tp('finance.q.answered', 3)]);

    // To do no longer holds it: answered, the documents still there, nothing more to press but them.
    expect(phone.texts()).toContain(t('finance.chat.answered'));
    expect(phone.texts()).toContain('Example Internet B.V.');
    expect(labels()).not.toContain('Voorbeeld Holding');
    expect(notices.failed).toEqual([]);
    await phone.unmount();
  });

  it('shows a question To do no longer holds as answered, with its documents', async () => {
    const { phone, labels } = await draw({
      kind: 'finance_question',
      entry: groupEntryKey({ key: 'supplier:fcp_gone' }),
      dossierIds: ['fds_demonet'],
    });
    expect(phone.texts()).toContain(t('finance.chat.answered'));
    expect(phone.texts()).toContain('Example Internet B.V.');
    expect(labels()).not.toContain(t('finance.which.private'));
    await phone.unmount();
  });
});
