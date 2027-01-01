/**
 * Canonical client-side row shape for `GET /api/v1/bank-accounts` items[].
 * Single source for every bank-account picker/table declaration in the app —
 * hand-maintained copies in the settlements and drafts routes risked drifting.
 */
export interface BankAccountOption {
  id: string;
  name: string;
  currency: string;
  glAccountId: string;
  glAccountCode: string;
  isActive: boolean;
}
