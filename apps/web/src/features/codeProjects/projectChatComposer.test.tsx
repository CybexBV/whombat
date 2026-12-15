/**
 * The project chat's box: `/` opens the Start something drawer in place of Chat's `/` list, and the narrow panel keeps
 * “File” to its icon with no emoji button.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mara, PRINCIPALS } from '@whombat/fixtures';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Composer } from '../messaging/Composer';

function ProjectBox({ onOpen }: { onOpen: () => void }) {
  const [value, setValue] = useState('');
  return (
    <Composer
      placeholder="Ask, an idea, a job or /"
      value={value}
      onValueChange={setValue}
      onSubmit={vi.fn()}
      mentionables={PRINCIPALS}
      viewerId={mara.id}
      variant="chat"
      onPickFiles={vi.fn()}
      slash={{ label: 'Prompts', onOpen }}
      compact
    />
  );
}

describe('the project chat’s box', () => {
  it('opens the drawer from its `/` button and from `/` typed into the empty box, which stays empty', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<ProjectBox onOpen={onOpen} />);
    await user.click(screen.getByRole('button', { name: 'Prompts' }));
    expect(onOpen).toHaveBeenCalledTimes(1);

    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.type(box, '/');
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(box.value).toBe('');
    expect(screen.queryByRole('listbox')).toBeNull();

    // A `/` inside words is only a letter.
    await user.type(box, 'a/b');
    expect(box.value).toBe('a/b');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('keeps “File” to its paperclip, still named for screen readers, and leaves the emoji button out', () => {
    render(<ProjectBox onOpen={vi.fn()} />);
    const file = document.querySelector('[data-composer-attach]') as HTMLButtonElement;
    expect(file.getAttribute('aria-label')).toBeTruthy();
    expect(file.textContent).toBe('');
    expect(document.querySelector('[data-composer-emoji]')).toBeNull();
  });
});
