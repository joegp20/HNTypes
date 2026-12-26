// terminalerror.ts
//
// TerminalError — a permanent, non-retryable failure. The worker will DLQ +
// delete immediately.
//
// Optional structured details feed the DLQ's standardized columns:
//   • code       → <dlq>.failure_code   (default 'other')
//   • addressRaw → <dlq>.address_raw
//   • address    → <dlq>.addr_fullstreet / addr_city / addr_state / addr_zip
//
// ONLY 'no_property_match' rows are eligible for late-registration replay.
// Every other code is dead.
//
// FAILURE_CODES MUST match public.dlq_failure_code_is_valid() in the DB.
// Unknown codes are stored as 'other' by the DLQ functions (never blocks).
//
// BACKWARD COMPATIBLE: `new TerminalError(message)` still works (code 'other');
// class name, .name, and instanceof behavior are unchanged.

export const FAILURE_CODES = [
  'no_property_match',      // replay-eligible
  'no_address',
  'address_unparseable',
  'property_lookup_error',
  'agent_unresolved',
  'agent_not_on_team',
  'agreement_dates_ambiguous',
  'input_invalid',
  'delta_unreadable_buyer',
  'max_attempts',
  'bad_payload',
  'other',
] as const;

export type FailureCode = typeof FAILURE_CODES[number];

// Structural match for both parseAddressLabel and parseInspectionAddressLabel output.
export interface ParsedAddressParts {
  address_fullstreet?: string | null;
  address_city?: string | null;
  address_state?: string | null;
  address_zipcode?: string | null;
}

export interface TerminalErrorDetails {
  code?: FailureCode;
  addressRaw?: string | null;
  address?: ParsedAddressParts | null;
}

export class TerminalError extends Error {
  readonly code: FailureCode;
  readonly addressRaw: string | null;
  readonly address: ParsedAddressParts | null;

  constructor(message: string, details: TerminalErrorDetails = {}) {
    super(message);
    this.name = 'TerminalError';
    this.code = details.code ?? 'other';
    this.addressRaw = details.addressRaw ?? null;
    this.address = details.address ?? null;
  }
}

// Extra named args for the *_to_dlq RPCs. Spread into the rpc() args object.
export interface DlqDetailParams {
  p_failure_code: FailureCode;
  p_address_raw: string | null;
  p_addr_fullstreet: string | null;
  p_addr_city: string | null;
  p_addr_state: string | null;
  p_addr_zip: string | null;
}

function clean(v: string | null | undefined): string | null {
  const t = (v ?? '').trim();
  return t === '' ? null : t;
}

export function dlqDetail(
  code: FailureCode,
  addressRaw?: string | null,
  address?: ParsedAddressParts | null,
): DlqDetailParams {
  return {
    p_failure_code: code,
    p_address_raw: clean(addressRaw),
    p_addr_fullstreet: clean(address?.address_fullstreet),
    p_addr_city: clean(address?.address_city),
    p_addr_state: clean(address?.address_state),
    p_addr_zip: clean(address?.address_zipcode),
  };
}

export function dlqDetailFromError(e: unknown, fallback: FailureCode = 'other'): DlqDetailParams {
  if (e instanceof TerminalError) return dlqDetail(e.code, e.addressRaw, e.address);
  return dlqDetail(fallback);
}