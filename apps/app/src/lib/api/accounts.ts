/**
 * Canonical client-side row shape for `GET /api/v1/ledger/accounts` items[].
 * Single source for every account picker/table declaration in the app —
 * hand-maintained copies here used to drift across 8+ sites.
 */
export interface AccountOption {
  id: string;
  code: string;
  name_en: string;
  account_type: string;
  is_active: boolean;
}
