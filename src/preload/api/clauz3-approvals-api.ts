import type {
  Clauz3ApprovalsSnapshot,
  Clauz3DecideArgs,
  Clauz3DecideResult
} from '../../shared/clauz3/clauz3-approval-view'

/** Window-only; see main/clauz3/clauz3-approval-window.ts. Carries card views, never keys. */
export type Clauz3ApprovalsApi = {
  list: () => Promise<Clauz3ApprovalsSnapshot>
  decide: (args: Clauz3DecideArgs) => Promise<Clauz3DecideResult>
  onChanged: (callback: (snapshot: Clauz3ApprovalsSnapshot) => void) => () => void
  /** A person clicked a request's notification: show and focus that card. */
  onReveal: (callback: (target: { cardId: string }) => void) => () => void
}
