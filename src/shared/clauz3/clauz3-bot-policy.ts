// A restricted bot's clauz3 approval policy, and how each of the bot's owner rules is enforced.
import { isOwnerRuleLine } from '../bot-memory-line-kinds'

/** Libraries a restricted bot's folder selects in this version: Orca (agents/core, agents/orca)
 *  and GitHub (stdlib:gh). The policy names a clause for each, so nothing else can be covered. */
export const CLAUZ3_BOT_LIBRARIES = ['agents/core', 'agents/orca', 'gh'] as const

export type Clauz3PolicyRule = {
  name: string
  decision: 'auto_approved' | 'auto_rejected'
  reason: string
  when_proven?: string[]
  unless_proven?: string[]
}

export type Clauz3ApprovalPolicy = {
  version: 1
  imports: Record<string, string>
  rules: Clauz3PolicyRule[]
}

/** How one owner rule of the bot holds once its chat runs restricted. */
export type Clauz3RuleEnforcement = {
  rule: string
  /** `enforced`: clauz3 guarantees it; `advisory`: the model is still only asked to follow it. */
  status: 'enforced' | 'advisory'
  how: string
}

export const CLAUZ3_BOT_READS_RULE: Clauz3PolicyRule = {
  name: 'bot-reads',
  decision: 'auto_approved',
  reason:
    'read-only bot work: GitHub commands only view, list, status, diff or checks, and Orca tools ' +
    "only read workers, tasks and the bot's items. Any merge, review, comment, reply, item change " +
    'or mail goes to the owner.',
  when_proven: ['orca.read_only()', 'gh.read_only()']
}

/**
 * The policy every restricted bot starts with: proven read-only work is approved at once, and
 * nothing else is decided by policy. With an explicit policy clauz3 keeps no remembered rules, so
 * every write (a merge included) reaches the owner's approval card.
 */
export function clauz3BotPolicy(): Clauz3ApprovalPolicy {
  return {
    version: 1,
    imports: {
      orca: 'cz3tools.agents.orca.trusted.contracts',
      gh: 'cz3tools.gh.trusted.contracts'
    },
    rules: [CLAUZ3_BOT_READS_RULE]
  }
}

const MERGE_OR_APPROVE = /\b(merg\w*|approv\w*)\b/i
const FORCE_PUSH = /\bforce[- ]?push/i
const PUSH = /\bpush\w*\b/i
const SLACK = /#[a-z0-9_-]+|\bslack\b/i

/** One owner rule's enforcement under the restricted policy. */
export function clauz3RuleEnforcement(rule: string): Clauz3RuleEnforcement {
  if (MERGE_OR_APPROVE.test(rule)) {
    return {
      rule,
      status: 'enforced',
      how:
        'No merge or review effect without a human decision: the only policy rule needs ' +
        'gh.read_only(), which rules out merge and review, and remembered rules are off.'
    }
  }
  if (FORCE_PUSH.test(rule) || PUSH.test(rule)) {
    return {
      rule,
      status: 'enforced',
      how: 'The bot selects no git library, so no program can push.'
    }
  }
  if (SLACK.test(rule)) {
    return {
      rule,
      status: 'advisory',
      how: 'Slack is not one of this bot’s libraries yet; the rule stays prose.'
    }
  }
  return {
    rule,
    status: 'advisory',
    how: 'No clauz3 contract maps it yet; the model is asked to follow it.'
  }
}

/** A MEMORY.md line's fact: without its bullet, its date and its ` · from: …` mark. */
function memoryFact(line: string): string {
  return line
    .replace(/^\s*[-*]\s+/, '')
    .replace(/^\d{4}-\d{2}-\d{2}\s+(?:\|\s*)?/, '')
    .replace(/\s+·\s+from:.*$/, '')
    .trim()
}

/** The owner's rules in a bot's MEMORY.md, each with how it is enforced. */
export function clauz3BotRuleEnforcements(memory: string): Clauz3RuleEnforcement[] {
  return memory
    .split('\n')
    .filter((line) => /^\s*[-*]\s+/.test(line))
    .map(memoryFact)
    .filter((fact) => fact.length > 0 && isOwnerRuleLine(fact))
    .map(clauz3RuleEnforcement)
}
