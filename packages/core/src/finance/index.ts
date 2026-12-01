/**
 * Whombat Finance's pure logic (`@whombat/core/finance`): money, Dutch VAT, routing, booking proposals, field checks,
 * periods and CSV. No I/O, so the server, the web app and the phone share it. The shapes it works on are in
 * `../domain/finance.ts`.
 */
export * from './booking.js';
export * from './csv.js';
export * from './fields.js';
export * from './money.js';
export * from './periods.js';
export * from './routing.js';
export * from './vat-nl.js';
