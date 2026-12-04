import { houseSwitchOffWords } from '@whombat/client/house-switch-off';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HaNeedsSourceRow, HouseHaNeedsPage } from './HouseSwitchOffScreens';

const BURROW = 'thuis';
const SOURCE = 'hsr_ha_thuis';
const w = houseSwitchOffWords('en');

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

async function page(reply?: (url: string, answer: Response) => Response | Promise<Response>) {
  const onToast = vi.fn();
  const onRemoved = vi.fn();
  const screen = await renderOnPhone(
    <HouseHaNeedsPage burrow={BURROW} sourceId={SOURCE} onToast={onToast} onRemoved={onRemoved} />,
    reply ? { reply } : {},
  );
  unmount = screen.unmount;
  await screen.settle();
  return { screen, onToast, onRemoved };
}

describe('what still needs Home Assistant on the phone', () => {
  it('says how much still needs it on the source’s row', async () => {
    const onOpen = vi.fn();
    const screen = await renderOnPhone(
      <HaNeedsSourceRow burrow={BURROW} sourceId={SOURCE} onOpen={onOpen} />,
    );
    unmount = screen.unmount;
    await screen.settle();
    expect(screen.texts()).toContain(w.still(8));
    await screen
      .buttons()
      .find((b) => b.label === `${w.open}: ${w.title}`)
      ?.press();
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('names each thing with what to do, and leaving one behind takes it off the list', async () => {
    const { screen } = await page();
    const texts = screen.texts();
    for (const name of ['Hanglamp eettafel', 'Tuinverlichting bij zonsondergang', 'Film kijken']) {
      expect(texts).toContain(name);
    }
    // Something Whombat itself uses is changed where it lives: no Leave behind for it.
    const labels = screen.buttons().map((b) => b.label);
    expect(labels).toContain(`${w.leaveBehind}: Spots keuken`);
    expect(labels).not.toContain(`${w.leaveBehind}: Tuinverlichting bij zonsondergang`);

    await screen
      .buttons()
      .find((b) => b.label === `${w.leaveBehind}: Spots keuken`)
      ?.press();
    await screen.settle();
    expect(screen.texts()).not.toContain('Spots keuken');
  });

  it('pauses with the switch, and keeps Remove shut while something needs it', async () => {
    const { screen } = await page();
    const remove = screen.buttons().find((b) => b.label === w.remove.button);
    expect(remove?.disabled).toBe(true);

    const [sw] = screen.all('Switch');
    expect(sw?.props.value).toBe(false);
    await act(async () => {
      sw?.props.onValueChange(true);
    });
    await screen.settle();
    expect(screen.all('Switch')[0]?.props.value).toBe(true);
    expect(screen.texts()).toContain(w.paused);
  });

  it('reads Home Assistant again on Check again, but not while it is paused', async () => {
    const asked: string[] = [];
    const { screen } = await page((url, answer) => {
      asked.push(new URL(url).pathname);
      return answer;
    });
    const refreshes = () => asked.filter((p) => p.endsWith('/house/inventory/refresh')).length;
    const check = () => screen.buttons().find((b) => b.label === w.check);
    await check()?.press();
    await screen.settle();
    expect(refreshes()).toBe(1);

    const [sw] = screen.all('Switch');
    await act(async () => {
      sw?.props.onValueChange(true);
    });
    await screen.settle();
    await check()?.press();
    await screen.settle();
    expect(refreshes()).toBe(1);
  });

  it('says Home Assistant was never read, not that nothing needs it, before its first read', async () => {
    const { screen } = await page(async (url, answer) => {
      if (!new URL(url).pathname.endsWith('/house/home-assistant/needs') || !answer.ok) return answer;
      const body = (await answer.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, readAt: null, ready: false, items: [], total: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    expect(screen.texts().filter((t) => t === w.neverRead)).toHaveLength(2);
    expect(screen.texts().some((t) => t.startsWith(w.still(0)))).toBe(false);
  });
});
