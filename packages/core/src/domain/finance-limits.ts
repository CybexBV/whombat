/** Finance's size limits, shared by the contracts and the server. */

/** The largest file the finance archive takes (an invoice, a statement, an audit file). */
export const FINANCE_DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;
/** Administrations on one Whombat. */
export const FINANCE_ADMINISTRATIONS_MAX = 50;
/** Rows a list answers at once. */
export const FINANCE_LIST_MAX = 200;
