#!/usr/bin/env node
// Development push for an Android emulator, without a Firebase project:
//
//   node scripts/push.mjs relay [--port 4498] [--serial emulator-5620]
//       A local stand-in for FCM. Start the server with FCM_RELAY_URL=http://127.0.0.1:4498/fcm and a debug
//       app with EXPO_PUBLIC_WHOMBAT_PUSH_RELAY=1 (it registers a `dev-relay:` token); every FCM message the
//       server sends is delivered to the emulator as FCM would deliver it — the app's native push handler
//       runs whether the app is open, in the background or killed.
//
//   node scripts/push.mjs inject <payload.json | -> [--serial emulator-5620]
//       Deliver one `PushPayload` (the FCM message's `data.payload`) from a file or stdin.
//
//   node scripts/push.mjs fcm [--port 4497] [--serial emulator-5610] [--log messages.jsonl]
//       A stand-in for FCM HTTP v1 itself, for control in `PUSH_MODE=live` (managed push, AP-29):
//       `POST /token` answers the service-account OAuth exchange, `POST /v1/projects/<p>/messages:send` delivers
//       the message's `data` to the intended debug app on the emulator. Only the time and package go to
//       `--log`. Point control at it with FCM_ENDPOINT=http://127.0.0.1:<port> and a
//       service account whose token_uri is http://127.0.0.1:<port>/token (`push.mjs service-account` prints one).
//
//   node scripts/push.mjs service-account [--port 4497]
//       Prints a throwaway service-account JSON (fresh RSA key) for the stand-in.
//
// Delivery goes through the debug build's `DebugPushReceiver` (modules/whombat-live/android/src/debug),
// which calls the same handler as the FCM service.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const command = args[0];
const serial = flag('serial', process.env.ANDROID_SERIAL);
const adb = join(process.env.ANDROID_HOME || join(homedir(), 'Android/Sdk'), 'platform-tools/adb');
const WHOMBAT = 'com.whombat.mobile';
const HOME = 'com.whombat.home';

// Match devRelayToken. FCM's restriction must agree with the token and can never choose an arbitrary receiver.
function debugPackage(message) {
  const token = message?.token;
  if (typeof token !== 'string' || !token.startsWith('dev-relay:')) return null;
  const home = token.startsWith('dev-relay:home-');
  const id = token.slice(home ? 'dev-relay:home-'.length : 'dev-relay:'.length);
  if (!/^[\w.-]{1,100}$/.test(id)) return null;
  const target = home ? HOME : WHOMBAT;
  const restricted = message.android?.restricted_package_name;
  return restricted === undefined || restricted === target ? target : null;
}

/** One foreground broadcast, as FCM high priority behaves. Never echo the payload, even on failure. */
function deliver(target, extra, json) {
  const result = spawnSync(
    adb,
    [
      ...(serial ? ['-s', serial] : []),
      'shell',
      'am',
      'broadcast',
      '-n',
      `${target}/com.whombat.live.DebugPushReceiver`,
      '-a',
      'com.whombat.live.DEBUG_PUSH',
      '-f',
      '0x10000000',
      '--es',
      extra,
      Buffer.from(json, 'utf8').toString('base64'),
    ],
    { stdio: 'ignore' },
  );
  if (result.status !== 0) throw new Error('debug broadcast failed');
  console.log(`${new Date().toISOString().slice(11, 19)} → ${target}`);
}

if (command === 'inject') {
  const source = args[1];
  if (!source) throw new Error('usage: push.mjs inject <payload.json | ->');
  const json = readFileSync(source === '-' ? 0 : source, 'utf8');
  try {
    JSON.parse(json);
    deliver(WHOMBAT, 'payload64', json);
  } catch {
    throw new Error('Could not inject the push payload');
  }
} else if (command === 'relay') {
  const port = Number(flag('port', '4498'));
  // One delivery at a time, in the order the server sent them.
  let queue = Promise.resolve();
  createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      try {
        const { message } = JSON.parse(body);
        const payloadJson = message?.data?.payload;
        const target = debugPackage(message);
        if (!target || typeof payloadJson !== 'string') throw new Error('invalid destination or payload');
        JSON.parse(payloadJson);
        queue = queue
          .then(() => deliver(target, 'payload64', payloadJson))
          .catch(() => console.error('Debug broadcast failed'));
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"name":"relayed"}');
      } catch {
        res.writeHead(400).end('Invalid relay message');
      }
    });
  }).listen(port, '127.0.0.1', () => {
    console.log(`FCM relay on http://127.0.0.1:${port}/fcm → ${WHOMBAT} / ${HOME}`);
  });
} else if (command === 'fcm') {
  const port = Number(flag('port', '4497'));
  const log = flag('log', null);
  let queue = Promise.resolve();
  createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const at = new Date().toISOString();
      if (req.method === 'POST' && req.url === '/token') {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(
            JSON.stringify({ access_token: 'standin-access-token', expires_in: 3600, token_type: 'Bearer' }),
          );
        return;
      }
      if (req.method === 'POST' && /^\/v1\/projects\/[^/]+\/messages:send$/.test(req.url ?? '')) {
        try {
          const { message } = JSON.parse(body);
          const { kind, ref } = message?.data ?? {};
          if (typeof kind !== 'string' || typeof ref !== 'string') throw new Error('no kind/ref in data');
          const target = debugPackage(message);
          if (!target) {
            res
              .writeHead(404)
              .end(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'UNREGISTERED' } }));
            return;
          }
          if (log) appendFileSync(log, `${JSON.stringify({ at, target })}\n`);
          queue = queue
            .then(() => deliver(target, 'data64', JSON.stringify(message.data)))
            .catch(() => console.error('Debug broadcast failed'));
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end('{"name":"projects/standin/messages/1"}');
        } catch {
          res.writeHead(400).end('Invalid FCM message');
        }
        return;
      }
      res.writeHead(404).end();
    });
  }).listen(port, '127.0.0.1', () => {
    console.log(`FCM stand-in on http://127.0.0.1:${port} → ${WHOMBAT} / ${HOME}`);
  });
} else if (command === 'service-account') {
  const port = Number(flag('port', '4497'));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  console.log(
    JSON.stringify({
      type: 'service_account',
      project_id: 'whombat-standin',
      client_email: 'standin@whombat-standin.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      token_uri: `http://127.0.0.1:${port}/token`,
    }),
  );
} else {
  console.log('usage: push.mjs relay [--port 4498] [--serial <emulator>] | inject <payload.json | ->');
  process.exit(command ? 1 : 0);
}
