import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ErrorNote } from './ListState';

describe('ErrorNote', () => {
  it('shows the message and calls onRetry when Retry is clicked, and has no Retry with nothing to retry', () => {
    const onRetry = vi.fn();
    const { unmount } = render(<ErrorNote message="Couldn’t load this." onRetry={onRetry} />);
    expect(screen.getByText('Couldn’t load this.')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    unmount();

    render(<ErrorNote message="This request isn’t here any more." />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
