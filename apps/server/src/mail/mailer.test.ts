import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import type { Logger } from '../services';
import { productionTestEnv } from '../test/env';
import { createMailer, type MailMessage } from './mailer';

const SIGN_IN: MailMessage = {
  to: 'victim@corp.test',
  subject: 'Your Whombat sign-in code: 482913',
  text: 'Sign in to Whombat:\n\nhttps://whombat.com/login/verify?token=ml_secret\n\nOr type this code: 482913\n',
};

function capture() {
  const lines: { obj: unknown; msg?: string }[] = [];
  const log = (obj: unknown, msg?: string) => lines.push({ obj, msg });
  const logger: Logger = { info: log, warn: log, error: log, debug: log };
  return { lines, logger, text: () => JSON.stringify(lines) };
}

describe('createMailer', () => {
  it('never writes the sign-in code, link or subject to the log outside development', async () => {
    for (const NODE_ENV of ['production', 'test'] as const) {
      const log = capture();
      const sent: unknown[] = [];
      const mailer = createMailer(
        loadConfig(NODE_ENV === 'production' ? productionTestEnv() : { NODE_ENV }),
        () => log.logger,
        {
          sendMail: async (m) => {
            sent.push(m);
          },
        },
      );
      await mailer.send(SIGN_IN);
      expect(log.lines).toHaveLength(1);
      expect(log.lines[0]).toEqual({ obj: { to: 'victim@corp.test' }, msg: 'email' });
      expect(log.text()).not.toContain('482913');
      expect(log.text()).not.toContain('ml_secret');
      if (NODE_ENV === 'production') expect(sent).toHaveLength(1);
    }
  });
});

/** A mail server that only listens: the name the mailer greets it with (EHLO), then it hangs up. */
async function greetingOf(env: Record<string, string>): Promise<string> {
  let resolve: (name: string) => void = () => {};
  const greeted = new Promise<string>((r) => {
    resolve = r;
  });
  const server = createServer((socket) => {
    socket.write('220 mail.example.com ESMTP\r\n');
    let buffered = '';
    socket.on('data', (chunk) => {
      buffered += chunk.toString();
      const hello = /^(?:EHLO|HELO) (\S+)\r\n/m.exec(buffered);
      if (hello?.[1]) {
        resolve(hello[1]);
        socket.destroy();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  try {
    const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    const mailer = createMailer(
      loadConfig(productionTestEnv({ SMTP_URL: `smtp://127.0.0.1:${port}`, ...env })),
      () => quiet,
    );
    await mailer.send({ to: 'person@example.com', subject: 's', text: 't' });
    return await greeted;
  } finally {
    server.close();
  }
}

describe('the SMTP greeting', () => {
  it('names the sender’s domain, never a loopback address or the machine’s own name', async () => {
    expect(await greetingOf({})).toBe('whombat.com');
    expect(await greetingOf({ MAIL_FROM: 'Our box <mail@box.example.com>' })).toBe('box.example.com');
    expect(await greetingOf({ MAIL_FROM: '"Ops <team>" <mail@box.example.com>' })).toBe('box.example.com');
    expect(await greetingOf({ MAIL_FROM: 'Box <post@bücher.example>' })).toBe('xn--bcher-kva.example');
  });

  it('takes the name it is given', async () => {
    expect(await greetingOf({ SMTP_HELO_NAME: 'mx1.example.com' })).toBe('mx1.example.com');
  });
});

describe('link tracking', () => {
  it('asks the mail service not to rewrite links or count opens, through the configured and the person’s own server', async () => {
    const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    const sent: { headers?: Record<string, string> }[] = [];
    const capture = {
      sendMail: async (m: { headers?: Record<string, string> }) => {
        sent.push(m);
      },
    };
    const config = loadConfig(productionTestEnv());
    await createMailer(config, () => quiet, capture).send(SIGN_IN);
    await createMailer(
      config,
      () => quiet,
      null,
      () => ({ transport: capture, from: 'me@example.com' }),
    ).send(SIGN_IN);
    expect(sent).toHaveLength(2);
    for (const m of sent)
      expect(m.headers).toMatchObject({
        'X-Mailgun-Track': 'no',
        'X-Mailgun-Track-Clicks': 'no',
        'X-Mailgun-Track-Opens': 'no',
      });
  });
});
