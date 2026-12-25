import { beforeAll, vi } from 'vitest';
import * as http from '../../../connections/http';
import type { OutboundResponse } from '../../../lib/outbound';

/** Only the last HTTP call is fake. Restore it before another file uses this worker. */
export function answerConnection(answer: (request: http.ConnectionRequest) => Promise<OutboundResponse>) {
  beforeAll(() => {
    const fetch = vi
      .spyOn(http, 'signedConnectionFetch')
      .mockImplementation((_services, _row, request) => answer(request));
    return () => {
      fetch.mockRestore();
    };
  });
}
