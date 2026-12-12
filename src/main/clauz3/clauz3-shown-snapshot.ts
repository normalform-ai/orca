import { isDeepStrictEqual } from 'node:util'

/**
 * The request fields a card displays, so the fields a decision is bound to. Absent fields are
 * pinned as null: clauz3 compares `record.get(key) == shown[key]`, so a field that appears after
 * display (a new `profile_error`, say) also counts as a change.
 */
export const CLAUZ3_SHOWN_FIELDS = [
  'request_id',
  // C3: who asked, as the host attested it; a re-attributed request gets a new card.
  'asker',
  'target',
  'program',
  'program_sha256',
  'guarantees',
  'coverage',
  'proofs',
  'library_mock_declarations',
  'contract_identities',
  'contract_descriptions',
  'contract_documentation',
  'profile_eligible',
  'profile_error',
  'approvals_paused'
] as const

/** Keyed by CLAUZ3_SHOWN_FIELDS; every field is present, absent ones as null. */
export type Clauz3ShownSnapshot = Readonly<Record<string, unknown>>

/** A deep copy of exactly what the card was built from; later edits to `record` cannot reach it. */
export function takeShownSnapshot(record: Record<string, unknown>): Clauz3ShownSnapshot {
  const snapshot: Record<string, unknown> = {}
  for (const field of CLAUZ3_SHOWN_FIELDS) {
    snapshot[field] = record[field] === undefined ? null : structuredClone(record[field])
  }
  return Object.freeze(snapshot)
}

/** Fields whose current value differs from what was shown; empty when the record still matches. */
export function shownFieldsChanged(
  snapshot: Clauz3ShownSnapshot,
  record: Record<string, unknown>
): string[] {
  return CLAUZ3_SHOWN_FIELDS.filter(
    (field) =>
      !isDeepStrictEqual(snapshot[field], record[field] === undefined ? null : record[field])
  )
}
