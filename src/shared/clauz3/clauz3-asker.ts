// Who asked for a restricted session's work, as Orca attests it to clauz3 (clauz3 change C3,
// normalform-ai/clauz3#79): the host sets it with the approver credential (`POST /api/asker`), every
// request submitted after carries it, the card shows it and the signed receipt binds it. The agent
// and its programs never get a say. Mirrors clauz3's `approvals/asker.py`.

export const CLAUZ3_ASKER_KINDS = ['owner', 'member', 'automation', 'bot'] as const
export type Clauz3AskerKind = (typeof CLAUZ3_ASKER_KINDS)[number]

/** clauz3's `MAX_ASKER_TEXT`: longer names and places are refused by the service. */
const MAX_ASKER_TEXT = 200

export type Clauz3Asker = {
  kind: Clauz3AskerKind
  name?: string
  via?: string
}

function isAskerKind(value: unknown): value is Clauz3AskerKind {
  return CLAUZ3_ASKER_KINDS.some((kind) => kind === value)
}

/** A label clauz3 accepts: trimmed, at most its limit, absent when empty. */
export function clauz3AskerText(text: string | undefined): string | undefined {
  const trimmed = text?.trim().slice(0, MAX_ASKER_TEXT)
  return trimmed || undefined
}

/** One line for a card, as clauz3's `describe_asker`: "Dana (member) via Slack". Null when the
 *  record carries no attested asker. */
export function describeClauz3Asker(value: unknown): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const kind = 'kind' in value ? value.kind : undefined
  const name = 'name' in value ? value.name : undefined
  const via = 'via' in value ? value.via : undefined
  if (!isAskerKind(kind)) {
    return null
  }
  const who = typeof name === 'string' && name ? `${name} (${kind})` : kind
  return typeof via === 'string' && via ? `${who} via ${via}` : who
}
