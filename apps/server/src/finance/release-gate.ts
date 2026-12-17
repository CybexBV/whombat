import { migrationTag } from '../db/migrate';
import type { ReleaseCompatibility } from '../managed/release-compatibility';

/**
 * The first schema of a release whose VAT gates and role masking know release B's account roles (`transit`,
 * `vat_settlement`, `vpb_payable`, `private_withdrawals`, `private_deposits`): release B writes them only when the
 * release the box would go back to recorded this migration or a later one in `runtime_releases`.
 */
export const FINANCE_ROLES_SCHEMA = '0075_finance_roles_marker';

/**
 * The first schema of the release whose VAT gates and role masking know Finance's `cash` role (receipts with their
 * payment): the release before it reads an account with that role as a purchase account, so the role is written only
 * while the release the box would go back to recorded this migration or a later one.
 */
export const FINANCE_RECEIPTS_SCHEMA = '0097_finance_receipts';

/**
 * The first schema of a release with Finance's double check on costs (`finance_purchase_pairs`): the cost answers
 * (*Receipt lost*, *No receipt for this kind*) are offered only when the release the box would go back to recorded this
 * migration or a later one, so a box that goes back never has the answers without the check.
 */
export const FINANCE_COST_CHECK_SCHEMA = '0099_finance_purchase_pairs';

/**
 * The first schema of a release with Finance's payment rules (`finance_bank_rules`): the money-in answers (*A customer
 * paid*, *A refund from a supplier*) are offered only when the release the box would go back to recorded this migration
 * or a later one, so a box that goes back never holds an answer its release can't read.
 */
export const FINANCE_BANK_RULES_SCHEMA = '0119_finance_bank_rules';

/**
 * The first schema of a release that reads Finance documents with AI (`finance_read` turns, suggestions kept apart from
 * a dossier's fields): the release before it doesn't know such a turn, and would run one still waiting as an ordinary
 * turn of the assistant, with its memory and tools. Found by its name in this build's migrations; a build without it
 * never starts such a read in production.
 */
export const financeAiReadingSchema = (): string | null => migrationTag('finance_ai_reading');

/**
 * The first schema of a release that knows the accountant's documents, AI reading of them included: the release before
 * it has no such file and refuses a `finance_read` turn about one, so a reading of one starts only once the release the
 * box would go back to recorded this migration or a later one. Found by its name in this build's migrations.
 */
export const financeAccountantSchema = (): string | null => migrationTag('finance_accountant');

export class FinanceReleaseGate {
  constructor(private readonly releases: ReleaseCompatibility) {}

  rolesReady(): Promise<boolean> {
    return this.releases.schemaReady(FINANCE_ROLES_SCHEMA);
  }

  receiptsReady(): Promise<boolean> {
    return this.releases.schemaReady(FINANCE_RECEIPTS_SCHEMA);
  }

  costAnswersReady(): Promise<boolean> {
    return this.releases.schemaReady(FINANCE_COST_CHECK_SCHEMA);
  }

  moneyInReady(): Promise<boolean> {
    return this.releases.schemaReady(FINANCE_BANK_RULES_SCHEMA);
  }

  aiReadingReady(): Promise<boolean> {
    return this.releases.schemaReady(financeAiReadingSchema);
  }

  /** Whether the accountant's files may be read with AI: the rollback release knows such a read too. */
  accountantReadingReady(): Promise<boolean> {
    return this.releases.schemaReady(financeAccountantSchema);
  }
}
