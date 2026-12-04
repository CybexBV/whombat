// Routes matter.js logs at WARN and above into Whombat's `IntegrationContext.log` and keeps decrypted
// TLV payloads and secrets out of log output.
import './bootstrap.js';
import { LogFormat, Logger, LogLevel } from '@matter/main';
import type { IntegrationContext } from '../integration.js';

type LogSink = IntegrationContext['log'];

const activeSinks: LogSink[] = [];
let configured = false;

/** Installs the global matter.js log destination so only WARN+ messages reach the active `ctx.log`. */
export function configureMatterLogging(): void {
  if (configured) return;
  configured = true;
  Logger.logPayloads = false;
  Logger.redactSecrets = true;
  Logger.level = LogLevel.WARN;
  const dest = Logger.destinations.default;
  if (dest) {
    dest.level = LogLevel.WARN;
    const plain = LogFormat.formats.plain;
    if (plain) dest.format = plain;
    dest.write = (text, message) => {
      if (message.level < LogLevel.WARN) return;
      const sink = activeSinks[activeSinks.length - 1];
      if (!sink) return;
      const fields = { facility: message.facility, detail: text.trim() };
      if (message.level >= LogLevel.ERROR) {
        sink.error('matter.js', fields);
      } else {
        sink.warn('matter.js', fields);
      }
    };
  }
}

configureMatterLogging();

/** Attaches `log` as the active sink for matter.js WARN+ logs until the returned detach callback runs. */
export function attachMatterLogger(log: LogSink): () => void {
  configureMatterLogging();
  activeSinks.push(log);
  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    const idx = activeSinks.lastIndexOf(log);
    if (idx >= 0) activeSinks.splice(idx, 1);
  };
}
