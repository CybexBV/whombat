/** The composer's emoji button, and emoji in message text. */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mara, PRINCIPALS } from '@whombat/fixtures';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Composer, type ComposerProps } from '../Composer';
import { insertAtSelection } from '../model';
import { RichText } from '../RichText';
import { __resetRecentEmojiForTests, RECENT_EMOJI_KEY } from './recentEmoji';

function ControlledComposer(props: Partial<ComposerProps> & { initial?: string }) {
  const [value, setValue] = useState(props.initial ?? '');
  return (
    <Composer
      placeholder="Message Dusty"
      value={value}
      onValueChange={setValue}
      onSubmit={vi.fn()}
      mentionables={PRINCIPALS}
      viewerId={mara.id}
      {...props}
    />
  );
}

beforeEach(() => {
  localStorage.clear();
  __resetRecentEmojiForTests();
});

describe('insertAtSelection', () => {
  it('puts the emoji at the caret or in place of the selection', () => {
    expect(insertAtSelection('hi there', 2, 2, '👋')).toEqual({ text: 'hi👋 there', caret: 4 });
    expect(insertAtSelection('hi there', 3, 8, '🎉')).toEqual({ text: 'hi 🎉', caret: 5 });
    expect(insertAtSelection('', 0, 0, '👍')).toEqual({ text: '👍', caret: 2 });
    expect(insertAtSelection('ab', 9, 9, '✅')).toEqual({ text: 'ab✅', caret: 3 });
  });
});

describe('the composer’s emoji button', () => {
  // The one composer (Chat and a thread's reply box) and the older room composer lay the button out apart.
  for (const variant of ['chat', 'composer'] as const) {
    it(`puts a picked emoji where the caret is (${variant})`, async () => {
      const user = userEvent.setup();
      render(<ControlledComposer variant={variant} initial="see you" />);
      const input = screen.getByRole('textbox') as HTMLTextAreaElement;
      await user.click(input);
      input.setSelectionRange(3, 3);
      await user.click(screen.getByRole('button', { name: 'Add an emoji' }));
      const picker = screen.getByRole('dialog', { name: 'Add an emoji to your message' });
      // Not a reaction: nothing in it is “yours”, nothing toggles.
      const cell = within(picker).getAllByRole('button', { name: 'face with tears of joy' })[0];
      expect(cell?.getAttribute('aria-pressed')).toBeNull();
      await user.click(cell as HTMLElement);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(input.value).toBe('see😂 you');
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(5);
      expect(JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) ?? '[]')).toEqual(['😂']);
    });
  }

  it('finds an emoji by search, Enter puts it in; Esc closes and goes back to the field', async () => {
    const user = userEvent.setup();
    render(<ControlledComposer variant="chat" />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(screen.getByRole('button', { name: 'Add an emoji' }));
    await user.keyboard('rocket{Enter}');
    expect(input.value).toBe('🚀');
    await user.click(screen.getByRole('button', { name: 'Add an emoji' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('a second press on the button closes the picker', async () => {
    const user = userEvent.setup();
    render(<ControlledComposer variant="chat" />);
    const button = screen.getByRole('button', { name: 'Add an emoji' });
    await user.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await user.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('emoji in message text', () => {
  it('draws each emoji in the colour emoji font, words and code left alone', () => {
    const { container } = render(<RichText text={'Done ✅ thanks 👩‍💻 · `🙂 in code` © 2026'} />);
    const emoji = [...container.querySelectorAll('span')].filter((s) => s.className.includes('emoji'));
    expect(emoji.map((s) => s.textContent)).toEqual(['✅', '👩‍💻']);
    expect(container.textContent).toBe('Done ✅ thanks 👩‍💻 · 🙂 in code © 2026');
    expect(container.querySelector('[data-large-emoji]')).toBeNull();
  });

  it('shows a message of one to three emoji large', () => {
    const { container, rerender } = render(<RichText text="🎉" />);
    expect(container.querySelector('[data-large-emoji]')?.getAttribute('data-large-emoji')).toBe('1');
    rerender(<RichText text="😂 😂 😂" />);
    expect(container.querySelector('[data-large-emoji]')?.getAttribute('data-large-emoji')).toBe('3');
    rerender(<RichText text="😂😂😂😂" />);
    expect(container.querySelector('[data-large-emoji]')).toBeNull();
    rerender(<RichText text="ok 👍" />);
    expect(container.querySelector('[data-large-emoji]')).toBeNull();
  });
});
