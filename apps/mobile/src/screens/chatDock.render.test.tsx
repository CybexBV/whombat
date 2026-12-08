import type { OpenQuestion } from '@whombat/core';
import { SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { renderOnPhone } from '../test/render';
import type { KeyboardRoom } from '../ui/keyboard';
import { ChatDock, type ChatDockComposerProps } from './chatDock';
import { QuestionCard } from './questionCard';

let mockRoom: KeyboardRoom = { available: 600, keyboardOpen: false };

vi.mock('../ui/keyboard', () => ({
  useKeyboardRoom: () => mockRoom,
}));

const QUESTION: OpenQuestion = {
  messageId: 'msg_q1',
  authorId: 'prn_dusty',
  question: 'Shall I install the update tonight between 3 and 5?',
  answers: ['Create update sensor', 'Update tonight', 'Both'],
};

describe('ChatDock and waiting question cards', () => {
  it('folds the question card’s chips while typing with the keyboard up and restores them when cleared or dismissed', async () => {
    mockRoom = { available: 600, keyboardOpen: false };
    let composerProps: ChatDockComposerProps | null = null;
    const renderDock = () => (
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
        <ChatDock
          above={null}
          question={{
            id: QUESTION.messageId,
            render: (compact) => (
              <QuestionCard
                question={QUESTION}
                asker="Dusty"
                onAnswer={vi.fn()}
                onShow={vi.fn()}
                disabled={false}
                compact={compact}
              />
            ),
          }}
          top={null}
          initialHasDraft={false}
        >
          {(props) => {
            composerProps = props;
            return null;
          }}
        </ChatDock>
      </BurrowProvider>
    );

    const phone = await renderOnPhone(renderDock(), { inner: createFixtureFetch() });
    try {
      await phone.settle();
      // Keyboard down: question and quick-reply chips both show.
      expect(phone.texts().join(' ')).toContain(QUESTION.question);
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(true);

      // Keyboard opens, draft still empty: chips stay available while the full card fits.
      mockRoom = { available: 268, keyboardOpen: true };
      await phone.rerender(renderDock());
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(true);

      // Typing a reply folds the quick-reply chips while keeping the question line tappable.
      await act(async () => {
        composerProps?.onHasDraft(true);
      });
      expect(phone.texts().join(' ')).toContain(QUESTION.question);
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(false);

      // Dismissing the keyboard brings the chips back even with the draft still present.
      mockRoom = { available: 600, keyboardOpen: false };
      await phone.rerender(renderDock());
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(true);

      // Opening the keyboard again folds them; clearing the draft restores them.
      mockRoom = { available: 268, keyboardOpen: true };
      await phone.rerender(renderDock());
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(false);
      await act(async () => {
        composerProps?.onHasDraft(false);
      });
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(true);
    } finally {
      await phone.unmount();
    }
  });

  it('folds the question card without oscillating when attachments crowd an empty composer, and passes the compact height to the composer', async () => {
    mockRoom = { available: 268, keyboardOpen: true };
    const seen = { props: null as ChatDockComposerProps | null };
    const renderDock = () => (
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
        <ChatDock
          above={null}
          question={{
            id: QUESTION.messageId,
            render: (compact) => (
              <QuestionCard
                question={QUESTION}
                asker="Dusty"
                onAnswer={vi.fn()}
                onShow={vi.fn()}
                disabled={false}
                compact={compact}
              />
            ),
          }}
          top={null}
          initialHasDraft={false}
        >
          {(props) => {
            seen.props = props;
            return null;
          }}
        </ChatDock>
      </BurrowProvider>
    );

    const phone = await renderOnPhone(renderDock(), { inner: createFixtureFetch() });
    try {
      await phone.settle();
      const questionWrapper = () =>
        phone
          .all('View')
          .find(
            (v) =>
              typeof v.props.onLayout === 'function' &&
              v.findAll((c) => c.props.testID === 'question-card').length > 0,
          );

      // Measure the expanded question card (155dp) and bar chrome with attachments (87dp): 268 - 155 - 87 = 26 < 46.
      await act(async () => {
        questionWrapper()?.props.onLayout({ nativeEvent: { layout: { height: 155 } } });
        seen.props?.onChromeHeight(87);
      });
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(false);

      // Reporting the new compact card height (52dp) must keep it folded (no oscillation) and pass 52dp to the composer.
      await act(async () => {
        questionWrapper()?.props.onLayout({ nativeEvent: { layout: { height: 52 } } });
      });
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(false);
      expect(seen.props?.occupiedAbove).toBe(52);

      // Removing attachments (chrome drops back to 23dp: 268 - 155 - 23 = 90 >= 46) restores the chips cleanly.
      await act(async () => {
        seen.props?.onChromeHeight(23);
      });
      expect(phone.buttons().some((b) => b.label === 'Update tonight')).toBe(true);
    } finally {
      await phone.unmount();
    }
  });
});
