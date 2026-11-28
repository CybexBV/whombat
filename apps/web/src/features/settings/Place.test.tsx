import { render } from '@testing-library/react';
import { Folder } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { PlaceState } from './Place';

describe('PlaceState', () => {
  it('shows Dusty standing in place of the icon’s tile when the state has a figure', () => {
    const { container } = render(
      <PlaceState kind="empty" icon={Folder} figure="crate" title="No files yet" />,
    );
    expect(container.querySelector('[data-dusty-figure="crate"]')).toBeTruthy();
    expect(container.querySelector('svg')).toBeNull();
  });

  it('keeps the icon’s tile otherwise', () => {
    const { container } = render(<PlaceState kind="empty" icon={Folder} title="No files yet" />);
    expect(container.querySelector('[data-dusty-figure]')).toBeNull();
    expect(container.querySelector('svg')).toBeTruthy();
  });
});
