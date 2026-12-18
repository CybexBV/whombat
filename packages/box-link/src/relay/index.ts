export {
  type AdmissionTicket,
  backoffDelay,
  createRelayDnsCache,
  RELAY_OUTAGE_GRACE_MS,
  RelayClient,
  type RelayClientCounters,
  type RelayClientOptions,
  type RelayDoorPort,
  type RelayOpenStream,
  type RelayStatus,
  type RelayTicketPort,
  relayUnreachable,
  relayUrl,
  ticketLabel,
  ticketPeerId,
} from './client';
export { followLinkWithRelay, RELAY_CLOSE_DELAY_MS, type RelayFollower } from './follow';
export { RELAY_MAX_MESSAGE_BYTES, RelayDuplex } from './stream';
