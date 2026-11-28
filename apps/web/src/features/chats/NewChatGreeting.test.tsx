import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewChatGreeting } from './NewChatGreeting';

afterEach(() => vi.useRealTimers());

describe('NewChatGreeting', () => {
  it('shows Dusty in the pose of the device’s hour, with his words and the plain line', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 28, 7, 30));
    const { container } = render(<NewChatGreeting says="Ask me anything." line="Ask Neo anything." />);
    const greeting = container.querySelector('[data-new-chat-greeting]') as HTMLElement;
    expect(greeting.dataset.newChatGreeting).toBe('morning');
    expect(greeting.querySelector('[data-dusty-figure]')?.getAttribute('data-dusty-figure')).toBe('morning');
    // Both are in the page; the pane's width decides which one shows (a container query).
    expect(screen.getByText('Ask me anything.')).toBeTruthy();
    expect(screen.getByText('Ask Neo anything.')).toBeTruthy();
  });

  it('takes a pose it is given', () => {
    const { container } = render(<NewChatGreeting says="a" line="b" pose="night" />);
    expect(container.querySelector('[data-dusty-figure]')?.getAttribute('data-dusty-figure')).toBe('night');
  });
});
