# Restricted bots (phase 2, first milestone)

An Orca bot set to **Restricted clauz3 session** runs its chat through a clauz3 restricted
session. The chat stays an ordinary native chat: same Claude Agent SDK transport, same transcript,
items and composer. The difference is the tool surface: the agent has no shell, no file tools and
no MCP servers except clauz3's bridge. Every GitHub or Orca action is a proved program. Read-only
programs are approved by the bot's policy. Anything that writes waits for the owner in the
approval card docked over the chat.

Builds on orca#2 (restricted terminal workers) and orca#3 (native approval panel). Needs:

- **clauz3** with `start --embedded` ([normalform-ai/clauz3#72](https://github.com/normalform-ai/clauz3/pull/72)),
  pinned with the `clauz3Command` setting until it merges.
- **clauz3-tools-agents** with the bot effects
  ([normalform-ai/clauz3-tools-agents#3](https://github.com/normalform-ai/clauz3-tools-agents/pull/3)),
  plus `stdlib:gh`, installed in the bot's folder:

  ```sh
  cd <bot folder>        # e.g. <userData>/bots/<bot>
  clauz3 install stdlib:gh
  clauz3 install gh:normalform-ai/clauz3-tools-agents   # agents/core + agents/orca
  ```

## How it fits together

| Piece                  | Where                                                                                                                      | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.session.before` | `src/main/runtime/agent-session/launch/structured-session-before.ts`, called from `structured-agent-launch-composition.ts` | Every structured start (chat, bot chat, background run, structured worker; create, resume, restore) asks it whether to run natively, restricted, or not at all, before any process starts. A refusal is a pre-spawn error. A restricted start gets no Orca tool servers, visuals or linked skills, and the agent's launch part must mark the restriction applied, or the launch is refused.                                                                                                                                                                                                                                                                 |
| Provider               | `src/main/clauz3/clauz3-session-before.ts`                                                                                 | Restricted if the bot's own setting or the host's `agentSessionModes[agent]` says so. Claude is restricted; any other agent, and a restricted bot's Look around, is refused; a tool-free tidy-up stays as it is. A bot uses its own policy; a plain chat or structured worker uses the agents/orca worker policy in its worktree.                                                                                                                                                                                                                                                                                                                           |
| Claude restriction     | `clauz3-claude-restricted-part.ts`, `clauz3-claude-session.ts`, `clauz3-claude-restriction.ts`                             | Wraps Orca's Claude launch part. Starts `clauz3 start claude --embedded --no-browser --approver-key-fd 3 --policy <policy>` in the chat's folder, reads the key and bridge spec from fd 3 (main owns the pipe), registers the approval service with the panel broker against the chat's pane, and replaces the SDK options: `tools: []`, only the six `mcp__clauz3__*` tools allowed, `strictMcpConfig` with the clauz3 server alone, no setting sources, plugins or extra directories, `dontAsk`, a `PreToolUse` hook that denies anything else, and the bot's instructions followed by clauz3's. Each launch replaces the chat's previous clauz3 session. |
| Hand-off parsing       | `clauz3-embedded-session.ts`                                                                                               | Refuses a line unless it is exactly a restricted session: loopback origin, no built-in tools or setting sources, exactly the bridge tools, hooks off, `dontAsk`, and no decision token, signing key or approver key in the bridge's environment.                                                                                                                                                                                                                                                                                                                                                                                                            |
| Per-bot setting        | `clauz3-bot-settings.ts`, `clauz3-bot-window.ts`, `Clauz3BotSettingsGroup.tsx`                                             | Off by default. Stored in the fork's own store, `<userData>/clauz3/settings.json`; each restricted bot's policy is main-written to `<userData>/clauz3/bots/<botId>/policy.json` (0600). Changed only from the Orca window's main frame: no CLI verb, runtime RPC, plugin or bot tool reaches it.                                                                                                                                                                                                                                                                                                                                                            |
| Rules → policy         | `src/shared/clauz3/clauz3-bot-policy.ts`                                                                                   | The policy auto-approves programs proved `orca.read_only()` and `gh.read_only()`. Nothing else is decided by policy. The settings page lists each owner rule from `MEMORY.md` and how it holds (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Panel in chat          | `Clauz3ChatApprovalDock` in `Clauz3ApprovalPaneDock.tsx`, rendered by `NativeChatSurface`                                  | The same card as orca#3, docked over the chat it belongs to.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Upstream seams (one to a few lines each): `structured-agent-launch-composition.ts` (the hook),
`structured-agent-runtime-registrations.ts` (wrap the Claude part),
`runtime-structured-agent-session-bootstrap.ts` and the runtime contract (wire the provider),
`claude-structured-launch-resolution.ts` (`allowedTools` in the options type),
`NativeChatSurface.tsx` / `NativeChatStructuredSession.tsx` (dock), `BotSettingsRoot.tsx`
(setting), preload and window services (IPC). `structuredAgentLaunchSources` moved to its own
file to keep the composition under its line limit.

### How the bot's rules map

| Owner rule                                      | Under the restricted policy                                                                                                                                                                                                                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "approve or merge PRs only when the owner asks" | **Enforced**: no merge or review effect without a human decision. The only auto rule needs `gh.read_only()`, which rules out `merge` and `review`, and a session with an explicit policy keeps no remembered ("Always allow") rules, so only the owner's card can decide one. |
| "never push" / "never force push"               | **Enforced**: the bot selects no git library, so no program can push.                                                                                                                                                                                                         |
| "only post in #release"                         | **Advisory**: Slack is not one of the bot's libraries yet.                                                                                                                                                                                                                    |
| anything else (`Prefers:`, unmapped rules)      | **Advisory**: still prose the model is asked to follow.                                                                                                                                                                                                                       |

### What the restricted chat can do (agents/orca, clauz3-tools-agents#3)

`item_list`, `item_show` (read), `item_comment`, `item_set_status`, `item_add`, `bot_reply`,
`message_worker`, plus `dispatch` (worker-start), `status`, `read_result`, `deny_prompt`. Contracts:
`only_items`, `comments_at_most`, `only_statuses`, `no_item_adds`, `bot_replies_at_most`,
`only_workers`, `denials_at_most`, `no_bot_writes`, and `read_only` / `only_to_coordinator` now rule
out every bot write. There is still no approve tool.

## Demo

Isolated dev build (`pnpm dev:fresh` with a scratch `ORCA_FRESH_PROFILE_DIR`, `--use-mock-keychain`),
clauz3 from #72 in a scratch venv pinned with `clauz3Command`, agents/orca from
clauz3-tools-agents#3 and `stdlib:gh` installed in the bot's folder. The installed Orca app, its
settings and real bots were not touched.

1. A new bot, "Toy Restricted" (Claude), with two owner rules added to its `MEMORY.md`. In its
   settings, **Restricted clauz3 session** is turned on; the page shows how each rule holds.
2. In a new chat: _"Read GitHub issue stablyai/orca#53812 and summarize it in one line. Then add
   an item 'Triage stablyai/orca#53812' and post your one-line summary as a comment on it."_
3. The agent read clauz3's authoring skill and the library docs through the bridge, then ran a
   `gh issue view` program, which the bot policy **auto-approved** (receipt `auto_approved`).
4. `item_add` came to the panel as a card over the chat and was approved (`approved_once`).
5. `item_comment` came as a second card, proving `only_items(["1"])` and `comments_at_most(1)`,
   and was approved. Orca's own timeline shows **Added** and **Commented on** for item 1, made by
   the bot from that chat.

The model's tool list in that chat was exactly the six `mcp__clauz3__*` tools (plus Anthropic's
server-side `advisor`, which has no local effects).

![demo](restricted-bot-demo.gif)

![bot setting](01-bot-setting.png)
![comment card](02-comment-card.png)
![done](03-done.png)

The first attempt in the recording fails: the dev build had no CLI bundle (`out/cli`), so the
effects' `orca` calls exited with an error and the agent stopped and reported it. After
`build-cli.mjs` (without `install-dev-cli`, so no global `orca-dev` symlink changed) the queued
second turn ran end to end.

## Still refused

- Restricted **non-Claude** chats (Codex, Pi, ACP agents): refused at create and at spawn. Their
  chat defaults fall back to a terminal agent, which orca#2's wrapper also refuses for them.
- **Look around** of a restricted bot (it reads through a shell allow-list).
- A host without `agent.session.before` (orca#2's gate is the backstop: every restricted structured
  start is refused).
- A bot whose agent is not Claude cannot be switched on.

## Known gaps

1. ~~**The agent process still has Orca's environment**~~ Done in milestone 2 (P9): the agent's
   process gets none of Orca's or the user's credentials and, on macOS, runs under a sandbox that
   denies Orca's profiles, sockets and the home credential folders. Inventory, boundary results and
   what remains (Linux, terminal workers, a per-session scoped token):
   [FINDINGS, Credential inventory](../clauz3-restricted-worker/FINDINGS.md#credential-inventory-p9-restricted-bots-milestone-2).
2. **Slack** is not wired: `clauz3-tools-slack` needs an `orca slack` backend (C5) before a
   restricted bot can post in Slack as itself; `bot_reply` covers the thread that woke the run.
3. **One clauz3 service per chat launch**, not per host (C4 proper). Each stops when its chat
   launches again or Orca exits; an idle chat's service stays up until then.
4. The **asker** (owner, member, automation) is not yet an attested request field (C3), so the
   policy cannot treat a Slack member's turn differently from the owner's.
5. `shown` is still re-checked by Orca only (C1), as in orca#3.
6. A bot's **first-run** chat starts before the owner can turn restriction on, so it runs natively.

## clauz3 core changes (DESIGN.md C1–C5)

|              | Change                                                                                               | Status                                                                                                            |
| ------------ | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| C4 (minimal) | `clauz3 start claude --embedded`: hand an embedding host the restricted session's bridge and options | **Done**: normalform-ai/clauz3#72. This milestone could not run without it.                                       |
| C1           | HTTP decision endpoint re-checks `shown`                                                             | Needed before a team uses the panel; Orca re-checks meanwhile.                                                    |
| C2           | `require_human` rule kind                                                                            | Not needed while bot policies are explicit (no remembered rules). Needed once "Always allow" comes back for bots. |
| C3           | Host-attested asker on requests                                                                      | Needed for member-scoped policies (Slack, Linear members).                                                        |
| C4 (full)    | One service, many sessions, per-workspace profiles                                                   | Needed for one approval service per host and for remote hosts.                                                    |
| C5           | `orca slack` backend for clauz3-tools-slack, `clauz3-tools-linear`, `stdlib:checks`                  | Slack backend is the next library step.                                                                           |

## Next milestone

1. **Slack as the bot**: an `orca slack` backend in clauz3-tools-slack, the bot policy's one
   auto-approved reply in the asking thread, and **C3** so members' turns carry an attested asker.
2. **Credential routing (P9)**: move gh and connector tokens out of the agent's environment into
   the clauz3 runner's only.
3. **One service per host (C4)**, so a bot's chats share one approval service and one profile.
4. **Look around** through clauz3 read-only programs instead of refusing it.
5. Pi chats (`restricted_pi.mjs` through Orca's Pi RPC launch).

## Attested asker (clauz3 C3)

Before Orca forwards a restricted chat's `run` to the clauz3 bridge, it tells the session's approval
service who asked for that turn's work, with the approver key (`POST /api/asker`,
normalform-ai/clauz3#79). The request the run submits carries it: clauz3 policy rules can select on
its kind, the signed receipt binds it, and the card shows **Asked by …**.

The asker comes from Orca's own record of whom the bot's running turn acts for (`readBotTurn`), never
from the model. The least trusted kind wins:

| The turn                                                                          | Attested asker                                                               |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| The owner typed it, or it acts only for the owner                                 | `owner`                                                                      |
| A member (Slack, Linear, GitHub, a shared teammate)                               | `member`, with their names and where, e.g. `Dana (member) via Slack channel` |
| An automation's run (even one acting for the owner)                               | `automation`, via its event                                                  |
| Another bot's request                                                             | `bot`                                                                        |
| An unknown asker, a paired device Orca can't place, or an agent's own CLI message | none: the card says **Asker not attested** and no asker rule applies         |

The asker is service-wide in clauz3, so Orca clears it when the chat's last run in flight returns: a
submission that arrives later is unattested, never stamped with whoever asks next. A run whose asker Orca can't read, or that the service refuses (a clauz3 without `/api/asker`), fails
before any program is submitted. The asker is one of the card's shown fields, so a request
re-attributed after display needs a new card.

Demo (dev build, 2026-12-10; clauz3 from #79, agents/orca from clauz3-tools-agents main): bot "Asker
Demo" set to Restricted clauz3 session; in a new chat the owner asked it to add an item. The card
said **Asked by owner** and the service's record held `{"kind": "owner"}`; approved, the bot added
item 1. Member, automation and bot askers are covered by unit tests only: a live Slack or automation
turn was not run.

![C3 card](07-c3-asker-card.png)
![approved](08-c3-approved.png)
