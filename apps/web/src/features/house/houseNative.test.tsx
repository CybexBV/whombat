import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import type { HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { HouseSetupStepCard, type HouseSetupStepCardProps } from './HouseSetupSteps';

function renderStep(step: HouseSetupStep, extra: Partial<HouseSetupStepCardProps> = {}) {
  const onAnswer = vi.fn<(answer: HouseSetupAnswer) => void>();
  const onFile = vi.fn<(file: File) => void>();
  const onCancel = vi.fn();
  const utils = render(
    <HouseSetupStepCard
      integration="hue"
      step={step}
      words={null}
      problem={null}
      busy={null}
      locale="en"
      onAnswer={onAnswer}
      onFile={onFile}
      onCancel={onCancel}
      {...extra}
    />,
  );
  return { ...utils, onAnswer, onFile, onCancel };
}

describe('a setup step, whatever the integration sends', () => {
  it('fills a form of every field kind and answers with typed values', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderStep({
      kind: 'form',
      stepKey: 'nibe.connection',
      fields: [
        { key: 'host', kind: 'host', labelKey: 'nibe.connection.host', optional: false },
        { key: 'password', kind: 'secret', labelKey: 'shelly.password', optional: false },
        { key: 'port', kind: 'number', labelKey: 'nibe.point_gateway.listen_port', optional: true },
        {
          key: 'transport',
          kind: 'select',
          labelKey: 'nibe.connection.transport',
          optional: false,
          options: ['nibegw', 'modbus_tcp'],
          value: 'nibegw',
        },
        { key: 'db', kind: 'toggle', labelKey: 'zigbee.choose_setup_mode.include_database', optional: true },
        {
          key: 'box',
          kind: 'text',
          labelKey: 'nibe.point_gateway.box_address',
          optional: true,
          readOnly: true,
          value: '192.0.2.5',
        },
        { key: 'name', kind: 'text', labelKey: 'acme.unknown_label', optional: true },
      ],
    });

    // Required fields ask once Continue was pressed; a number field asks for a number.
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getAllByText('Fill this in.').length).toBe(2);
    expect(screen.getByLabelText(/password/i).getAttribute('type')).toBe('password');

    const inputs = screen.getAllByRole('textbox');
    await user.type(inputs[0] as HTMLElement, '192.0.2.40');
    await user.type(screen.getByLabelText(/password/i), 'pw');
    const port = inputs.find((el) => el.getAttribute('inputmode') === 'decimal') as HTMLElement;
    await user.type(port, 'twelve');
    expect(screen.getByText('Enter a number.')).toBeTruthy();
    await user.clear(port);
    await user.type(port, '9999');
    await user.selectOptions(screen.getByRole('combobox'), 'modbus_tcp');
    await user.click(screen.getByRole('switch'));
    // Read only: shown to copy, never sent; a label nobody phrased reads “Value”.
    expect(screen.getByText('192.0.2.5')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(screen.getByText('Value')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAnswer).toHaveBeenCalledWith({
      kind: 'form',
      values: { host: '192.0.2.40', password: 'pw', port: 9999, transport: 'modbus_tcp', db: true },
    });
  });

  it('waits for a pressed button with a countdown', async () => {
    const user = userEvent.setup();
    const step = { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 } as const;
    const { onAnswer, rerender } = renderStep(step);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'pressed' });
    rerender(
      <HouseSetupStepCard
        integration="hue"
        step={step}
        words={null}
        problem={null}
        busy={{ since: Date.now(), progress: null }}
        locale="en"
        onAnswer={onAnswer}
        onFile={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText('Waiting for the button…')).toBeTruthy();
    expect(screen.getByText(/0:(30|29) left/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens a pairing window and listens', async () => {
    const user = userEvent.setup();
    const step = { kind: 'pairing_window', stepKey: 'zwave.step.include_window', seconds: 60 } as const;
    const { onAnswer } = renderStep(step, { integration: 'zwave' });
    await user.click(screen.getByRole('button', { name: 'Start pairing' }));
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'pairing_open' });
    renderStep(step, { integration: 'zwave', busy: { since: Date.now(), progress: null } });
    expect(screen.getByText('Listening for the device…')).toBeTruthy();
    expect(screen.getByText(/1:00 left|0:59 left/)).toBeTruthy();
  });

  it('takes a code from the device', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderStep(
      { kind: 'pin', stepKey: 'zwave.step.s2_pin', length: 5 },
      { integration: 'zwave' },
    );
    const code = screen.getByLabelText(/Code/);
    expect(code.getAttribute('maxlength')).toBe('5');
    // A number keypad, and a hint that says how long the code is (no QR code here).
    expect(code.getAttribute('inputmode')).toBe('numeric');
    expect(screen.getByText(/5-digit code/)).toBeTruthy();
    expect(screen.queryByText(/QR/)).toBeNull();
    const next = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    // Only digits go in, and only the whole code goes out.
    await user.type(code, '12a3');
    expect((code as HTMLInputElement).value).toBe('123');
    expect(next.disabled).toBe(true);
    await user.click(next);
    expect(onAnswer).not.toHaveBeenCalled();
    await user.type(code, '45');
    expect(next.disabled).toBe(false);
    await user.click(next);
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'pin', pin: '12345' });
  });

  it('checks a file before it goes, and shows how far it is', async () => {
    const step: HouseSetupStep = {
      kind: 'file',
      stepKey: 'knx.import_file',
      accept: ['.knxproj', '.xml', '.csv'],
      maxBytes: 1024,
    };
    const { onFile, container } = renderStep(step, { integration: 'knx' });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(screen.getByText(/Takes \.knxproj, \.xml, \.csv, up to/)).toBeTruthy();

    fireEvent.change(input, { target: { files: [new File(['x'], 'home.pdf')] } });
    expect(screen.getByText('This isn’t one of .knxproj, .xml, .csv.')).toBeTruthy();
    fireEvent.change(input, { target: { files: [new File(['x'.repeat(2048)], 'home.knxproj')] } });
    expect(screen.getByText(/too large/)).toBeTruthy();
    fireEvent.change(input, { target: { files: [new File([], 'home.csv')] } });
    expect(screen.getByText('This file is empty.')).toBeTruthy();
    const good = new File(['<xml/>'], 'home.xml');
    fireEvent.change(input, { target: { files: [good] } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onFile).toHaveBeenCalledWith(good);

    renderStep(step, { integration: 'knx', busy: { since: Date.now(), progress: 0.4 } });
    expect(screen.getByText('Sending the file… 40%')).toBeTruthy();
  });

  it('chooses some of what was found', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderStep(
      {
        kind: 'choose',
        stepKey: 'knx.choose_devices',
        choices: [
          { key: '1/1/1', name: 'Keuken spots', chosen: true },
          { key: '1/1/2', name: 'Eettafel', chosen: true },
          { key: '2/1/1', name: 'Rolluik', chosen: false },
        ],
      },
      { integration: 'knx' },
    );
    expect(screen.getByText('2 of 3 chosen')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Choose none' }));
    expect(screen.getByText('0 of 3 chosen')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: /Rolluik/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'choose', keys: ['2/1/1'] });
  });

  it('asks before setting a thing up again', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderStep(
      { kind: 'confirm', stepKey: 'house.repair_confirm', title: 'Shelly Pro 2PM', instanceId: 'hin_1' },
      { integration: 'shelly' },
    );
    expect(screen.getByText(/Shelly Pro 2PM is already set up/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Don’t change it' }));
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: 'confirm', confirmed: false });
    await user.click(screen.getByRole('button', { name: 'Set it up again' }));
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: 'confirm', confirmed: true });
  });

  it('shows what went wrong, the integration’s advice and more detail', async () => {
    const user = userEvent.setup();
    renderStep(
      {
        kind: 'form',
        stepKey: 'matter.pairing_code',
        fields: [{ key: 'code', kind: 'text', labelKey: 'matter.pairing_code.label', optional: false }],
      },
      {
        integration: 'matter',
        problem: { code: 'wrong_code', hintKey: 'matter.pairing_code.hint', detail: 'checksum failed' },
      },
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('That code didn’t work.');
    expect(alert.textContent).toMatch(/digit/i);
    await user.click(within(alert).getByText('More detail'));
    expect(within(alert).getByText('checksum failed')).toBeTruthy();
  });

  it('shows the advice once when the field already carries it', () => {
    renderStep(
      {
        kind: 'form',
        stepKey: 'matter.pairing_code',
        fields: [
          {
            key: 'code',
            kind: 'text',
            labelKey: 'matter.pairing_code.label',
            hintKey: 'matter.pairing_code.hint',
            optional: false,
          },
        ],
      },
      {
        integration: 'matter',
        problem: { code: 'wrong_code', hintKey: 'matter.pairing_code.hint', detail: null },
      },
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('That code didn’t work.');
    expect(alert.textContent).not.toMatch(/digit/i);
    expect(screen.getAllByText(/digit/i)).toHaveLength(1);
  });

  it('phrases a key only the integration knows with its own English, else a plain line', () => {
    renderStep(
      { kind: 'press_button', stepKey: 'acme.press_dial', seconds: 30 },
      { words: { 'acme.press_dial': 'Turn the dial to 3.' } },
    );
    expect(screen.getByText('Turn the dial to 3.')).toBeTruthy();
    renderStep({ kind: 'press_button', stepKey: 'acme.press_other', seconds: 30 });
    expect(screen.getByText('Fill in what Philips Hue asks for, then continue.')).toBeTruthy();
  });

  it('cancels from the step', async () => {
    const user = userEvent.setup();
    const { onCancel } = renderStep({ kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('the house’s own integrations in House settings', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
    try {
      localStorage.removeItem('whombat:house-status:v1');
    } catch {
      // ignore
    }
  });

  const services = (waitMs = 0) =>
    fixtureServices({ house: 'seeded', houseNative: 'seeded', houseNativeWaitMs: waitMs });

  async function openSettings(user: ReturnType<typeof userEvent.setup>, waitMs = 0) {
    renderApp('/house', services(waitMs));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    return screen.findByRole('dialog', { name: 'House settings' });
  }

  const rowOf = (el: HTMLElement) => el.parentElement?.parentElement as HTMLElement;

  it('adds a source: found first, then everything by name with its maker’s mark, then a setup to the end', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user);
    await user.click(within(sheet).getByRole('button', { name: 'Add a source' }));
    await within(sheet).findByText('Philips Hue · 192.0.2.21');
    const headings = within(sheet)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    expect(headings.indexOf('Found on your network')).toBeLessThan(
      headings.indexOf('Everything Whombat can set up'),
    );
    expect(sheet.querySelector('[data-mark="hue"]')).toBeTruthy();
    expect(sheet.querySelector('[data-mark="zwave"]')).toBeTruthy();
    // Shelly is set up already: it opens, it doesn't set up twice.
    expect(
      within(rowOf(within(sheet).getByText('Shelly · 192.0.2.31'))).getByRole('button', { name: /^Open\b/ }),
    ).toBeTruthy();

    await user.click(
      within(rowOf(within(sheet).getByText('Philips Hue · 192.0.2.21'))).getByRole('button', {
        name: 'Set up',
      }),
    );
    const host = await within(sheet).findByDisplayValue('192.0.2.21');
    expect(host).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Continue' }));
    await within(sheet).findByText(/link button/i);
    await user.click(within(sheet).getByRole('button', { name: 'Continue' }));
    await within(sheet).findByText('Hue Bridge is set up');
    await user.click(within(sheet).getByRole('button', { name: 'Done' }));
    await within(sheet).findByText('Everything Whombat can set up');
  });

  it('stops a setup when the person goes back', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user);
    await user.click(within(sheet).getByRole('button', { name: 'Add a source' }));
    await within(sheet).findByText('Everything Whombat can set up');
    await user.click(
      within(rowOf(within(sheet).getByText('DoorBird'))).getByRole('button', { name: 'Set up' }),
    );
    await within(sheet).findByText('Leaving stops this setup.');
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await within(sheet).findByText('Everything Whombat can set up');
    expect(within(sheet).queryByText('Leaving stops this setup.')).toBeNull();
  });

  it('shows an integration’s page: health, devices, and what removing one came to', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user);
    const matter = await within(sheet).findByText('Matter');
    await user.click(within(rowOf(matter)).getByRole('button', { name: /^Open\b/ }));
    await within(sheet).findByText('Answering');
    await within(sheet).findByText('Hall motion');
    expect(within(sheet).getByRole('button', { name: 'Add a device' })).toBeTruthy();

    // Forgotten: gone from Whombat, the person resets the device too.
    await user.click(
      within(rowOf(within(sheet).getByText('Hall motion'))).getByRole('button', { name: 'Remove' }),
    );
    const ask = await screen.findByRole('alertdialog', { name: 'Remove Hall motion?' });
    await user.click(within(ask).getByRole('button', { name: 'Remove' }));
    await within(sheet).findByText(/Reset the device too/);
    await waitFor(() => expect(within(sheet).queryByText('Hall motion')).toBeNull());

    // Refused: the device stays; the integration's own English reason waits under More detail.
    await user.click(
      within(rowOf(within(sheet).getByText('Front door lock'))).getByRole('button', { name: 'Remove' }),
    );
    const ask2 = await screen.findByRole('alertdialog', { name: 'Remove Front door lock?' });
    await user.click(within(ask2).getByRole('button', { name: 'Remove' }));
    const kept = await within(sheet).findByText('Matter kept Front door lock.');
    expect(kept.textContent).not.toMatch(/Remove it there/);
    const reason = within(sheet).getByText(/Remove it there\./);
    expect(reason.closest('details')).toBeTruthy();
    expect(within(sheet).getByText('Front door lock')).toBeTruthy();

    // Unpaired.
    await user.click(
      within(rowOf(within(sheet).getByText('Espresso plug'))).getByRole('button', { name: 'Remove' }),
    );
    const ask3 = await screen.findByRole('alertdialog', { name: 'Remove Espresso plug?' });
    await user.click(within(ask3).getByRole('button', { name: 'Remove' }));
    await within(sheet).findByText('Espresso plug is removed.');
  });

  it('asks for a Z-Wave device’s button while removing it, and offers no setting up again', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user);
    const zwave = await within(sheet).findByText('Z-Wave');
    await user.click(within(rowOf(zwave)).getByRole('button', { name: /^Open\b/ }));
    await within(sheet).findByText('Garden valve');
    // A single integration has no way to set it up again: a new setup adds a device to it.
    expect(within(sheet).queryByRole('button', { name: 'Set up again' })).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Add a device' })).toBeTruthy();

    await user.click(
      within(rowOf(within(sheet).getByText('Garden valve'))).getByRole('button', { name: 'Remove' }),
    );
    const ask = await screen.findByRole('alertdialog', { name: 'Remove Garden valve?' });
    expect(within(ask).getByText(/press the button on Garden valve/)).toBeTruthy();
    await user.click(within(ask).getByRole('button', { name: 'Remove' }));
    const kept = await within(sheet).findByText(/Z-Wave kept Garden valve/);
    expect(kept.textContent).toMatch(/press its button/);
    expect(kept.textContent).not.toMatch(/exclusion mode/);
    expect(
      within(sheet)
        .getByText(/exclusion mode/)
        .closest('details'),
    ).toBeTruthy();
  });

  it('closes a remove question with Escape first, and keeps the page while a removal runs', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user, 300);
    const zwave = await within(sheet).findByText('Z-Wave');
    await user.click(within(rowOf(zwave)).getByRole('button', { name: /^Open\b/ }));
    await within(sheet).findByText('Bathroom floor');

    await user.click(
      within(rowOf(within(sheet).getByText('Bathroom floor'))).getByRole('button', { name: 'Remove' }),
    );
    await screen.findByRole('alertdialog', { name: 'Remove Bathroom floor?' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(sheet).getByText('Bathroom floor')).toBeTruthy();

    await user.click(
      within(rowOf(within(sheet).getByText('Bathroom floor'))).getByRole('button', { name: 'Remove' }),
    );
    const ask = await screen.findByRole('alertdialog', { name: 'Remove Bathroom floor?' });
    await user.click(within(ask).getByRole('button', { name: 'Remove' }));
    await within(ask).findByText('Press the button on Bathroom floor now…');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog', { name: 'Remove Bathroom floor?' })).toBeTruthy();
    await within(sheet).findByText('Bathroom floor is removed.');
    expect(within(sheet).getByText('Garden valve')).toBeTruthy();
  });

  it('says when a hub refused its key and sets it up again', async () => {
    const user = userEvent.setup();
    const sheet = await openSettings(user);
    const shelly = await within(sheet).findByText('Shelly Pro 2PM');
    await user.click(within(rowOf(shelly)).getByRole('button', { name: /^Open\b/ }));
    await within(sheet).findByText('The key was refused: set it up again');
    // A hub that isn't single has no “Add a device”; its devices go with it.
    expect(within(sheet).queryByRole('button', { name: 'Add a device' })).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Set up again' }));
    await within(sheet).findByDisplayValue('192.0.2.31');
    await user.click(within(sheet).getByRole('button', { name: 'Continue' }));
    await user.type(await within(sheet).findByLabelText(/password/i), 'new-password');
    await user.click(within(sheet).getByRole('button', { name: 'Continue' }));
    await within(sheet).findByText(/Shelly Pro 2PM is already set up/);
    await user.click(within(sheet).getByRole('button', { name: 'Set it up again' }));
    await within(sheet).findByText('Shelly Pro 2PM is set up again');
    await user.click(within(sheet).getByRole('button', { name: 'Done' }));
    await within(sheet).findByText('Answering');
  });
});
