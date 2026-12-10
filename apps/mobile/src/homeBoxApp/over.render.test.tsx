/**
 * A Home box's own pages over the place that opens them: from a page there they open over it, which stays drawn
 * under them; the open Whombat's place takes a link's too, and with none the app opens them by themselves.
 */
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
import { Button } from '../ui/primitives';
import { HomePagesOver, homePagesOver, useOpenHomePages } from './over';

const navigate = vi.fn();
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => ({ navigate }) }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));

function Place() {
  const open = useOpenHomePages();
  return (
    <>
      <Text>The Whombat</Text>
      <Button label="Open Linden Lane" onPress={() => open({ screen: 'box', box: 'box_linden' })} />
    </>
  );
}

const pages = (start: { screen: string; box?: string }, back: () => void) => (
  <>
    <Text>{`Pages of ${start.box ?? 'add'}`}</Text>
    <Button label="Back" onPress={back} />
  </>
);

describe('a Home box’s pages over a place', () => {
  it('open over the place, which stays under them, and back closes them', async () => {
    const screen = await renderOnPhone(
      <HomePagesOver pages={pages}>
        <Place />
      </HomePagesOver>,
    );
    await screen
      .buttons()
      .find((b) => b.label === 'Open Linden Lane')
      ?.press();
    expect(screen.texts()).toEqual(expect.arrayContaining(['The Whombat', 'Pages of box_linden']));
    expect(navigate).not.toHaveBeenCalled();
    await screen
      .buttons()
      .find((b) => b.label === 'Back')
      ?.press();
    expect(screen.texts()).not.toContain('Pages of box_linden');
    await screen.unmount();
  });

  it('take a link over the open Whombat; with none, the app opens them by themselves', async () => {
    expect(homePagesOver.open({ screen: 'add' })).toBe(false);
    const screen = await renderOnPhone(
      <HomePagesOver app pages={pages}>
        <Text>The Whombat</Text>
      </HomePagesOver>,
    );
    await act(async () => {
      expect(homePagesOver.open({ screen: 'box', box: 'box_linden' })).toBe(true);
    });
    expect(screen.texts()).toContain('Pages of box_linden');
    // What a link or a tap opens in the Whombat shows: the pages close.
    await act(async () => homePagesOver.close());
    expect(screen.texts()).not.toContain('Pages of box_linden');
    await screen.unmount();
    expect(homePagesOver.open({ screen: 'add' })).toBe(false);
  });

  it('open in the demo world’s own navigator, which has no such place', async () => {
    const screen = await renderOnPhone(<Place />);
    await screen
      .buttons()
      .find((b) => b.label === 'Open Linden Lane')
      ?.press();
    expect(navigate).toHaveBeenCalledWith('HomeBox', { box: 'box_linden' });
    await screen.unmount();
  });
});
