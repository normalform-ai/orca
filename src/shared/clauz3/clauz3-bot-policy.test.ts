import { describe, expect, it } from 'vitest'
import { clauz3BotPolicy, clauz3BotRuleEnforcements } from './clauz3-bot-policy'

describe('clauz3BotPolicy', () => {
  it('auto-approves only proven read-only GitHub and Orca work', () => {
    const policy = clauz3BotPolicy()
    expect(policy.rules).toHaveLength(1)
    expect(policy.rules[0]).toMatchObject({
      decision: 'auto_approved',
      when_proven: ['orca.read_only()', 'gh.read_only()']
    })
    expect(Object.keys(policy.imports).sort()).toEqual(['gh', 'orca'])
  })
})

describe('clauz3BotRuleEnforcements', () => {
  const memory = [
    '# Memory',
    '- 2026-11-01 Rule: approve or merge PRs only when the owner asks',
    '- 2026-11-02 Rule: never force push',
    '- 2026-11-03 Rule: only post in #release · from: Slack, Dana',
    '- 2026-11-04 Prefers: draft PRs',
    '- 2026-11-05 Fact: CI takes 20 minutes'
  ].join('\n')
  const rules = clauz3BotRuleEnforcements(memory)

  it('lists the owner’s rules, not facts', () => {
    expect(rules.map((rule) => rule.rule)).toEqual([
      'Rule: approve or merge PRs only when the owner asks',
      'Rule: never force push',
      'Rule: only post in #release',
      'Prefers: draft PRs'
    ])
  })

  it('enforces "merge only when the owner asks" as no merge without a human decision', () => {
    expect(rules[0]).toMatchObject({ status: 'enforced' })
    expect(rules[0].how).toMatch(/No merge or review effect without a human decision/)
  })

  it('enforces push rules (no git library) and keeps Slack and preferences advisory', () => {
    expect(rules.map((rule) => rule.status)).toEqual([
      'enforced',
      'enforced',
      'advisory',
      'advisory'
    ])
  })
})
