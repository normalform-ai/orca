# clauz3 in Orca: restricted sessions and native approvals

Design, 2026-11-28. Fork: [normalform-ai/orca](https://github.com/normalform-ai/orca),
kept in step with [stablyai/orca](https://github.com/stablyai/orca) `main`
(`0ac67a2e8af` at the time of writing). No code in this change.

## Goal

Depending on configuration, Orca bots and Orca worker sessions (Claude, Pi,
and later others) run as restricted [clauz3](https://github.com/normalform-ai/clauz3)
sessions. In a restricted session every side effect leaves the agent as a
clauz3 program. The program is proved against contracts, and a person
approves it in an approvals panel inside Orca, unless a policy decides it.
In the other direction, clauz3 programs dispatch work to Orca sessions
(`stdlib:orca`, clauz3 #49) and carry a signed delegation ceiling (clauz3 #50).

The main guarantee does not change: an agent cannot cause an effect that a
person, or a policy that person wrote, did not approve. Orca supplies the
launch path, the UI, notifications, remote hosts and the phone. It never
becomes a party that can approve.

### Prior work this builds on

- clauz3 `docs/research/orca-integration.md` (2026-11-28): verified Orca CLI
  facts, plugin hook limits, the Orca bridge sketch, and seven asks of the
  Orca maintainers. This document uses its numbering as **Ask 1..7**.
- clauz3 #49 (`stdlib:orca`), #50 (delegated authority), PR #58 (chat
  bridges, `BridgeHost.decide_request(id, decision, shown=...)`), PR #59
  (conversation mailbox).
- clauz3 `src/clauz3/approvals` (FastAPI approval service, decisions,
  policies, profiles, receipts).
- A parallel spike is getting one Orca worker to run restricted. This
  document does not repeat that work. It fixes the target the spike should
  grow into (§1.4, Phase 1).

### What Orca upstream already has

The design depends on these facts about upstream `main`:

| Fact | Where |
| --- | --- |
| Bots run in **native chat** (structured sessions), not terminals. Claude runs through the Claude Agent SDK, Pi through RPC with Orca-loaded extensions. | `src/shared/bots/bot-record-schemas.ts` (`BOT_AGENTS`), `src/main/claude/structured/launch/*`, `src/main/pi/rpc/launch/*` |
| A **read-only session mode** exists: `look-around` (an allow-list of read commands, enforced in an SDK `PreToolUse` hook) and `reply-only` (`tools: []`, `strictMcpConfig`, `disableAllHooks`). The second one is almost exactly clauz3's restricted Claude options. | `src/main/claude/claude-structured-read-only-options.ts`, `src/main/bots/bot-look-around-policy.ts` |
| `agent.launch.before` covers **terminal** agent spawns only (window, runtime, CLI, automation, orchestration). Native-chat sessions do not pass through it. | `src/main/ipc/pty/spawn/spawn-agent-launch-plugin-hook.ts` |
| `agent.tool.before` blocks only for Claude Code, has a 2 s budget, and fails open unless `onError: deny`. | `src/main/agent-hooks/tool-events/agent-tool-plugin-hooks.ts` |
| Approval UI already exists: an inline card for agent permission prompts, a coordinator's worker-approval feed, and a bot-group approval dock. | `src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.tsx`, `.../worker-approvals/NativeChatWorkerApprovals.tsx`, `src/renderer/src/components/bots/BotGroupApprovalDock.tsx` |
| Bot rules are `Rule:` / `Prefers:` / `Decided:` lines in the bot's `MEMORY.md`. Only the owner's words may change them, but they are prose the model reads. | `src/shared/bot-memory-line-kinds.ts` |
| "Who can ask" is the bot's `members` list plus connector identities resolved by Orca Cloud. | `BotMemberSchema`, `src/shared/connector-asker-contract.ts`, `src/shared/bots/bot-access-grant.ts` |
| Chat permission modes: `ask`, `accept-edits`, `auto`, `full-access`. | `src/shared/agent-launch/permissions/agent-chat-permission-mode.ts` |
| Per-repo settings live on `Repo` (for example `agentWorkspaceTrust`, `ghAccount`) and in the committed `orca.yaml`. Global settings include `agentCmdOverrides` and `agentDefaultEnv` per agent. | `src/shared/repository/repo-types.ts`, `src/shared/workspace-setup/orca-yaml.ts`, `src/shared/settings/global-settings-types.ts` |
| `Repo.ghAccount` binds a login, and Orca resolves a short-lived `gh` token at spawn and injects it into that child's environment. | `repo-types.ts` |

## 1. Session modes and configuration

### 1.1 Modes

There are three modes. Each mode is a property of a session (one chat or one
worker), resolved at launch.

| Mode | Native tools the agent keeps | Effects | Intended for |
| --- | --- | --- | --- |
| `off` | All (today's Orca) | Native, under Orca's permission mode | Default for existing users; any agent |
| `worktree` | `Read`, `Glob`, `Grep`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, **confined to the session's worktree** (realpath check in `PreToolUse`). No `Bash`, `WebFetch`, `WebSearch`, `Task`/`Agent`, or MCP servers other than clauz3's and Orca's bookkeeping server (§4.2). | Everything that leaves the worktree goes through a clauz3 program: `git push`, `gh`, Slack, Linear, `orca`, HTTP, and running checks (§4.3) | Coding workers |
| `strict` | None (`tools: []`). The clauz3 MCP tools (`run`, `status`, `tools`, `libraries`, `list_skills`, `read_skill`) and Orca's bookkeeping server only. | Every effect, including file reads and writes, goes through a clauz3 program. `stdlib:filesystem` reads under the workspace are auto-approvable (§5). | Bots, and workers on untrusted repos |

What restricted removes, in short: the shell (in both restricted modes),
network access from the agent process (both), and file writes outside the
worktree (both). `strict` also removes direct reads. What stays: in
`worktree`, reads and edits inside the worktree. In both modes, the agent can
still talk and write clauz3 programs.

Why `worktree` exists: a coding worker that has to write a proved program for
every edit is unusable. Edits inside a disposable worktree are not effects
anyone else sees until a push, and the push is proved. The confinement check
reuses the look-around hook pattern: an SDK `PreToolUse` hook outranks the
user's allow rules and full access, and it also covers MCP tools.

Why no shell in `worktree`: a shell is a network client, a credential reader
and a way to run `orca` and `gh` directly, which would bypass every contract.
Tests run through a checks layer instead (§4.3).

`worktree` needs one more piece: the agent's `Read` must not reach credential
files inside the worktree (`.env`, `*.pem`). The confinement hook refuses
paths that match the repo's `clauz3.deny_read` globs. The default list is
`.env*`, `**/*.pem`, `**/id_*`, `.git/config`.

### 1.2 Which agents can be restricted

A mode is honoured only where it can be enforced. Otherwise the launch is
refused (it fails closed), the same way clauz3's `providers.check_mode`
refuses today.

| Agent | `worktree` | `strict` | Mechanism |
| --- | --- | --- | --- |
| Claude (native chat) | yes | yes | SDK options: `tools`, `allowedTools`, `disallowedTools`, `strictMcpConfig: true`, `settingSources: []`, `settings.disableAllHooks`, plus an Orca `PreToolUse` hook, and the clauz3 MCP server in `mcpServers` |
| Claude (terminal worker) | yes | yes | Launch rewritten to `clauz3 start claude …` (the spike's path, `agent.launch.before`) |
| Pi (native chat) | yes | yes | Orca already loads Pi extensions over RPC (`pi-extension-file.ts`). Load clauz3's `restricted_pi.mjs` and turn native tools off. |
| Codex, OpenCode, Antigravity, others | no | no | Refused. The bot or worker picker greys them out with "can't run restricted yet". |

### 1.3 Where the mode is set, and how settings combine

There are four layers. The strictest setting wins, with one exception
(owner loosening, below).

1. **Host default** (Orca settings → clauz3, stored on the host): the
   default mode for bots and for workers. Shipped defaults: bots `off`,
   workers `off`, so nothing changes until the owner turns it on. The
   recommended preset that a first-run card offers is bots `strict`,
   workers `worktree`.
2. **Repo**: an owner setting on the repo (host-side), and an optional
   committed `orca.yaml` key:

   ```yaml
   clauz3:
     min_mode: worktree          # a repo can only raise the mode
     deny_read: [".env*", "secrets/**"]
     checks: { test: "just test", lint: "just lint" }   # §4.3
     policy: .clauz3/policy.toml # extra mandatory rules, tighten-only
   ```

   A committed file is written by whoever can push to the repo, so it may
   only tighten. It can raise the mode, add deny-reads, and add
   `unless_proven` (auto-reject) rules. It cannot add auto-approve rules or
   lower the mode.
3. **Workspace**: per worktree or folder workspace. This covers "this one
   workspace is a scratch experiment" and "this one handles a customer's
   repo".
4. **Bot**, or for a worker, the **dispatch**: a bot's own mode, and a
   `--clauz3-mode` on `worker-start` (a coordinator may raise the mode, never
   lower it).

**Owner loosening.** Only the owner, in Orca's UI on the host, can set a
layer below a mode that a higher layer sets (for example, workspace `off`
under host `worktree`). The UI confirms it and names what is lost, and the
workspace header shows a badge for as long as it holds. Agents cannot reach
this setting: there is no CLI verb for it, and the runtime RPC refuses it
from non-owner callers.

The resolved mode is stamped on the session record. A session never changes
mode while it lives. A change takes effect at the next launch, and resuming a
restricted conversation unrestricted is refused, as clauz3 does today
(`chat.py`: "This conversation was started in restricted mode").

**Storage.** To keep fork patches small (§6), fork state lives in its own
store under Orca's user data directory (`clauz3/settings.json`, keyed by
host, repo id, workspace id and bot id). It does not live in `GlobalSettings`,
`Repo` or `BotSchema`, whose zod schemas would drop unknown keys and would
conflict with upstream on every rebase. The only schema-adjacent change is
reading the `clauz3:` key from `orca.yaml`, done in fork code.

### 1.4 What a restricted launch does

At session start, fork code in the Orca main process:

1. resolves the mode (above) and refuses unsupported agents;
2. ensures the host's approval service is running (§3) and gets a
   **request-only** token for this session (it can create requests and read
   their status, but cannot decide them);
3. writes the session's **policy bundle** to a directory the agent cannot
   write to (outside the worktree, under Orca's user data). The bundle holds
   the mandatory rules from the bot and repo (§1.5), templated auto-approve
   rules with this session's literals filled in (branch, repo slug, workspace
   path; §5), and any delegation ceiling (§3.4);
4. builds the agent options from §1.2 and adds the clauz3 MCP server with
   `CLAUZ3_APPROVAL_SERVICE`, the request token, the session id and the
   policy-bundle path. It does **not** add `CLAUZ3_APPROVAL_DECISION_TOKEN`
   or the signing key;
5. moves the credentials that Orca normally injects into the agent's
   environment (the `ghAccount` token, connector tokens) into the trusted
   layer runner's environment. The agent process does not get them. This
   matters: today Orca puts the `gh` token in the agent child's environment,
   where any shell or `Read` of `/proc/self/environ` could reach it.

For terminal workers the spike's `clauz3 start claude` path does steps 2–5
itself. Phase 1 moves steps 2, 3 and 5 into Orca so that both launch paths
share them.

### 1.5 Bot rules and "Who can ask" as policies and contracts

Today a bot's `Rule: never merge unless the owner asks` is a sentence that
the model is trusted to follow. Under clauz3 it becomes a policy that the
approval service enforces.

**Rules → mandatory policy rules.** For each owner-kind memory line
(`isOwnerKind`), Orca offers a translation in the bot's settings page, under
"Rules → enforced". A translation is a contract clause plus the policy
behaviour, shown next to the sentence:

| Memory line | Enforced as |
| --- | --- |
| `Rule: never merge unless the owner asks` | No auto-approve rule may cover `gh.merge`, and every program that is not proved to satisfy `gh.never_actions(["merge"])` goes to the **owner's** card, never to a policy (a `require_human` rule kind, see below). |
| `Rule: never force push` | `unless_proven: git.never_force_push()` → `auto_rejected` |
| `Rule: only post in #release` | `unless_proven: slack.only_post_to_channels(["#release"])` → `auto_rejected` |
| `Prefers: draft PRs` | not enforced (preferences stay prose) |

The model may suggest translations. The owner confirms each one, and only
the main process writes the bot's `clauz3-policy.toml`. Lines with no
translation stay prose and are marked "advisory" in the UI, so the owner can
see which rules are guaranteed and which are only requested.

clauz3 needs a third rule kind next to `when_proven` (auto-approve) and
`unless_proven` (auto-reject): **`require_human`**. If a program does not
entail the clause, no policy or remembered rule may decide it, so it always
reaches a person. "Never merge unless the owner asks" is exactly that kind
of rule. (This is **clauz3 change C2**.)

**Who can ask → asker-scoped policy.** Every turn a bot runs records who
started it: the owner (desktop or phone), a member via Slack, Linear or
GitHub ("asked by `<name>` via `<bot>`"), an automation, or another bot.
Orca passes the asker to the clauz3 session with each turn. Requests from
that turn carry it as a **request field**, so it is part of `shown`, appears
on the card, and is bound into the receipt. Policies can select on it:

```toml
# clauz3-policy.toml for bot "release" (main-process written)
[[rule]]
name = "members: read-only auto"
decision = "auto_approved"
asker = "member"                       # owner | member | automation | bot
when_proven = ["gh.read_only()", "slack.read_only()", "orca.read_only()"]

[[rule]]
name = "members never cause writes without the owner"
decision = "require_human"
asker = ["member", "bot"]
unless_proven = ["gh.read_only()", "slack.messages_at_most(1)"]
```

So a Slack member's request can at most get a read-only auto-approval and
one reply. Anything else waits for the owner. The asker comes from Orca's
main process (Orca Cloud's resolved connector identity), never from the
model's text. clauz3 needs the asker as an attested request field set by the
session host, not by the program (**clauz3 change C3**).

## 2. Native approvals panel

### 2.1 Where it lives

The same card component is used in three places:

1. **Inline in the session's chat**, in the slot where
   `NativeChatApprovalCard` shows agent permission prompts today. A pending
   clauz3 request is a new approval subject kind (`clauz3-program`) beside the
   existing tool-permission subjects, so the chat's "waiting on you" state,
   the composer lock and the timeline record all work unchanged.
2. **Coordinator feed**: `NativeChatWorkerApprovals` lists workers' pending
   clauz3 requests next to their permission prompts. The coordinator agent
   gets the escalation mail as today, but no agent can decide a clauz3
   request (§2.4). The feed shows "only you can approve this".
3. **Approvals page** on the app rail: every pending request on every
   connected host, grouped by host → workspace → session, with filters
   (bot, repo, asker) and a history tab of decided requests and receipts.

For bots, a pending request also sets the bot item's status to **Needs you**
(an Orca-written event, not a bot write), so it shows up in the bot's panel
and on the phone.

### 2.2 What the card shows

The card shows what the clauz3 web card shows (`service.py`
`_render_card`), field for field. These fields form the `shown` set:

| Section | Content | Source |
| --- | --- | --- |
| Header | session, workspace, host, agent; **asker** ("asked by Dana via Slack #ops"); time | request + Orca session |
| Summary | the request summary (`_summary`) | request |
| Guarantees | the proved contracts, rendered as on the web (`render_guarantees`) | `guarantees` |
| Coverage gaps | per effect, with severity colour and detail (`coverage_detail`, `COVERAGE_LABEL`, `coverage_severity`). A gap is shown as a warning above the buttons, not folded away. | `coverage` |
| Fixed lines | Delegate events: "After hand-off, an Orca `<agent>` worker on `<server>` acts in `<repo>` under its own permissions …" (or "…held to the ceiling below" with #50) | request |
| Mock declarations | when present | `mock_declarations` |
| Program | the full source with syntax highlighting, scrollable, never truncated; line count | `program` |
| Hash | `program_sha256`, first 12 characters, full value on hover or copy | `program_sha256` |
| Policy note | which rule would have matched and why it didn't decide ("require_human: Rule 'never merge'") | service evaluation |

Buttons: **Approve once**, **Always allow…** (only when the request is
`profile_eligible`; opens a confirmation that states the remembered rule's
scope: which workspace, and which guarantees a future program must prove),
**Reject**, and **Request changes** (`request_more`, with a feedback field
that goes back to the agent as untrusted text).

The card refuses to offer any approve button if it could not render every
`shown` field in full: an unknown field, a render error, or a program the
highlighter rejects (in that case it falls back to plain text, never to
nothing). This keeps the bridge rule: never approve what you could not show.

### 2.3 Keyboard, notifications, mobile and remote

**Keyboard.** `⌘⇧A` opens the Approvals page. On a focused card, `J`/`K` move
between requests, `⌘↩` approves once, `⌘⌫` rejects, `R` opens Request
changes, and `⌘⇧↩` opens Always allow (its confirmation needs a second
`⌘↩`). Approve keys are inert for 750 ms after a card first appears or
changes, and while the program pane is still loading. This stops a
keystroke meant for the composer from approving a card that just appeared.
Keys are registered through Orca's keybindings so the user can rebind them.

**Notifications.** A new request posts an OS notification ("clauz3: release
bot wants to run a program: post 1 message to #release"), following the bot's
`notifications.needsPermission` and the host's quiet settings. The
notification shows the summary only, never the program or any secret.
Clicking it opens the card. A badge on the rail icon counts pending requests.

**Mobile.** Orca's phone app already shows the Needs-you group and answers
bot asks. It renders the same card from a shared model (`src/shared/clauz3`),
with the program pane full-screen and the hash at the top. A decision travels
over the existing paired mobile bridge to the host's main process as an
owner-device action. The phone never holds the decision token.

**Remote.** Each Orca host (`orca serve` server, or the desktop itself) runs
its own approval service and keeps its own keys (§3). A desktop paired to a
server lists that server's requests through runtime RPC
(`clauz3.requests.list`, `clauz3.requests.watch`) and sends decisions with
`clauz3.requests.decide`. The server's main process performs the decision
locally. Hosts reached over SSH or WSL without `orca serve` cannot run
restricted sessions in v1: the mode is refused there, consistent with the
plugin hooks not covering those hosts yet.

### 2.4 Key custody, `program_sha256` and `shown` parity

Three secrets matter: the **decision token** (it authorizes
`POST /api/requests/{id}/decision`), the **Ed25519 signing key** (it signs
receipts), and the **request token** (it lets a session submit and poll).

- The signing key and the decision token are generated on first use and kept
  in the OS keychain through Orca's secure storage (`src/shared/secure-storage`,
  macOS Keychain, DPAPI, Secret Service). They are passed only to the
  approval-service child process that Orca's main process supervises, and
  are held in main-process memory. They never go to the renderer, a plugin,
  an agent's environment, a terminal, a log or a bot chat.
- The renderer never sends a decision over HTTP. It calls the IPC method
  `clauz3:decide({cardId, decision, feedback})`. Main looks up the **exact
  request snapshot it sent to that card** (by `cardId`, a one-time nonce
  minted when the card was rendered) and posts the decision with
  `shown = snapshot[guarantees, coverage, program, program_sha256, asker,
  fixed_lines, mock_declarations]`. A compromised or out-of-date renderer
  therefore cannot get a decision applied to anything other than what main
  delivered for display.
- The service re-checks `shown` against the record, under the lock that
  signs the receipt. If the request changed, or was already decided, it
  returns 409, and the card shows "This request changed after it was shown"
  and reloads. Today only the in-process `BridgeHost.decide_request` accepts
  `shown`. The HTTP decision endpoint must accept it as well
  (**clauz3 change C1**, small).
- The approval web UI's sign-in link carries the approver key. Orca never
  shows it, never opens it in its embedded browser on the agent's behalf, and
  scrubs it from port-detection labels (`orca ports`). The web UI stays
  available for debugging through an owner-only "Open in browser" action,
  which mints a fresh short-lived link in main.
- No agent path can decide. `orchestration approve`, `gate-resolve`,
  `reply`, `send` and bot item writes are agent verbs, and none of them maps
  to a clauz3 decision. The only callers of `clauz3:decide` are the owner's
  renderer and the owner's paired devices. That closes Ask 1 inside the fork:
  the decision does not depend on Orca's `actor.kind == "owner"`, because it
  never travels through items at all.

## 3. Topology

### 3.1 One approval service per Orca host

The recommendation is one approval service process per Orca host (the
desktop's local host, and each `orca serve` server), supervised by that
host's main process. It serves many sessions.

Why not one per workspace: N processes, N ports and N key sets, and a
restart storm when Orca starts. It would also need per-workspace keychain
entries and would make the Approvals page aggregate N endpoints. Isolation
between workspaces matters, but it belongs at the level of profiles and
policies, and the service already separates those:

- **profiles** (remembered "Always allow" rules) are scoped per workspace
  (repo + workspace id). A rule remembered in repo A is never consulted for
  repo B.
- **policy bundles** are per session (§1.4).
- **receipts** carry the session id and workspace id.

This needs the clauz3 service to host many sessions with per-session policy
and profile selection (**clauz3 change C4**, part of the planned
SessionManager).

### 3.2 clauz3 sessions and Orca workspaces

| clauz3 (planned SessionManager) | Orca |
| --- | --- |
| session | one Orca chat session (native chat) or one worker dispatch, in one workspace |
| one mailbox per session, one turn at a time (PR #59) | Orca's native chat already queues messages during a turn. Each Orca turn is one mailbox submission. |
| several sessions in one project folder | several chats or workers in one Orca workspace. Each is its own clauz3 session sharing the workspace's profile. |
| session history | stays in the Orca workspace (`.clauz3/` beside the chat). Orca never removes it on its own (a worktree removal asks first, as today). |
| gateway mode (no browser) | the Orca panel is the decision surface. The web UI is optional. |

### 3.3 Remote Orca servers

The approval service runs **on the host where the agent and its trusted
layers run**, because that is where the credentials and side effects are.
A desktop paired to a server is a viewer and decision surface for that
server's service (§2.3). Phones pair to whichever host they already pair to.
A request never crosses hosts in order to be decided on a different host's
service.

### 3.4 Delegation (clauz3 #49, #50)

- A clauz3 program on host A dispatches through `stdlib:orca` (§4). The
  Delegate card line says what the receiver may do.
- With #50, A's service signs a delegation (task-text hash, target, ceiling,
  expiry). It travels as an opaque task attachment. Until Orca has a field
  for it (Ask 3), it travels as a fenced block in the spec, as the research
  note describes.
- On host B, Orca's main process (not the agent) reads the attachment when
  it launches the worker, verifies it with A's verifying key, binds the first
  dispatch id, and puts the ceiling into the worker's policy bundle as
  mandatory rules.
- **Verifying keys.** Pairing hosts (`orca environment add`) is the natural
  point to exchange clauz3 verifying keys. The fork stores each paired host's
  key in the fork's store. The owner sees its fingerprint when pairing.

## 4. Tool libraries a restricted bot needs

### 4.1 Inventory

| Library | Status | Backend in Orca | Key contracts |
| --- | --- | --- | --- |
| `stdlib:git` | exists | local `git` in the worktree | `only_push_to_branch`, `never_force_push` |
| `stdlib:gh` | exists | `gh` with the token resolved from `Repo.ghAccount`, placed in the **runner's** environment | `only_repo`, `never_actions(["merge"])`, `runs_at_most`, `read_only` |
| `stdlib:filesystem` | exists | local | path allow-lists, read-only |
| `stdlib:web_fetch`, `web_search` | exist | local | host allow-lists |
| `stdlib:google_workspace` | exists | needs the bot's Google account binding | per-API |
| Slack | **exists** as `clauz3-tools-slack` (Slack Web API with an internal app token) | Orca bots talk to Slack through **Orca's connector** (Orca Cloud), not a workspace token. Add a second effect backend that calls `orca slack post/read`, so posts keep Orca's "asked by" threading and no extra Slack app is needed. Reuse the contracts as they are. | `only_channels`, `only_post_to_channels`, `read_only`, `messages_at_most` |
| Linear | **missing**. New `clauz3-tools-linear`, backed by `orca linear …` | Orca connector | `only_teams`, `only_issues`, `read_only`, `comments_at_most`, `never_actions(["delete"])` |
| `stdlib:orca` | **planned** (#49) | `orca orchestration` CLI | `only_servers`, `only_repos`, `only_agents`, `only_placements`, `at_most_dispatches`, `exact_task_text`, `no_bot_handoffs`, `read_only`. Never wraps `approve` or `gate-resolve`. |
| checks | **missing**. New `stdlib:checks` (§4.3) | local sandbox | `only_checks(["test","lint"])`, `network_off()` |

### 4.2 Orca's own bookkeeping

Bots manage their own items, status, memory notes and replies through `orca
bot …` commands, which the bot preamble teaches. A restricted bot has no
shell, so it cannot run them. These are Orca-internal state, not outward
effects, so they do not need proofs. The fork exposes them as an **Orca
bookkeeping MCP server** with a fixed allow-list: `item list/show/add/set`
(status, comment, ask), `chats`, `work list`, non-owner memory lines, and the
reply to the current turn. Owner-kind memory lines stay owner-only, as
upstream enforces today. Anything that leaves Orca (a Slack post, a Linear
comment, a dispatch) is a clauz3 effect. The look-around allow-list
(`READ_COMMANDS` in `bot-look-around-policy.ts`) is the starting point for
the read half.

### 4.3 Running checks without a shell

A `worktree` worker needs tests. `stdlib:checks.run(name)` runs only commands
declared in `orca.yaml` `clauz3.checks` (or the repo's `justfile` targets
named there). It runs them in the worktree with network off: `sandbox-exec`
on macOS and `bwrap` on Linux, with a timeout, returning bounded output as
untrusted text. A policy can auto-approve `checks.only_checks([...])` with
`checks.network_off()`, so test runs cost no clicks. Arbitrary commands
remain out of reach. A worker that needs one asks the owner, who can change
`orca.yaml` or loosen the workspace's mode.

## 5. Approval fatigue

Cards are expensive. Most programs a bot or worker runs should be decided by
rules, and the remaining cards should be ones worth reading. Rules are
evaluated in this order:

1. **Mandatory rules** (bot rules, repo `policy`, delegation ceiling):
   `unless_proven` → `auto_rejected`, `require_human` → straight to a card.
   These rules cannot be overridden by anything below.
2. **Auto-approve, proven read-only.** A shipped policy auto-approves
   programs that entail the read-only contract of every layer they touch
   (`gh.read_only()`, `slack.read_only()`, `linear.read_only()`,
   `orca.read_only()`, `filesystem.only_read_paths([<workspace>])`), **and**
   have no coverage gaps. A program with a gap is never auto-approved, even
   when it is read-only, because the gap is exactly where the proof is weak.
   Each auto-approval still produces a receipt and a history row, and the
   Approvals page has an "auto" filter.
3. **Templated session rules**, filled in at launch with the session's
   literals:
   - `worktree` workers: `git.only_push_to_branch("<this branch>")` together
     with `git.never_force_push()` → auto; `gh.only_repo("<slug>")`,
     `gh.only_draft_prs()`, `gh.runs_at_most(1)` → auto;
     `checks.only_checks(...)` with `checks.network_off()` → auto.
   - bots: one reply in the thread that asked
     (`slack.only_post_to_channels([<asking channel>])`,
     `slack.messages_at_most(1)`) → auto when the asker is the owner or a
     member.

   The owner turns templates on and off per bot and per repo. They are off
   by default for members' turns, except the single reply.
4. **Remembered rules** ("Always allow", `approved_remember`): scoped to the
   workspace's profile. They are listed in Settings → clauz3 → Remembered
   rules with what each covers, when it was made, how often it has fired,
   and Revoke. A rule that has not fired for 30 days is flagged for review.
5. **Card.**

Two more measures:

- **Batching by the agent.** The clauz3 skill already tells agents to put
  related effects in one program. The panel shows each session's
  cards-per-hour, so a noisy session stands out.
- **Digest for bots.** When the owner is away, bot requests wait as Needs-you
  items. They do not repeat notifications: one notification per bot per
  burst, then a count.

## 6. Patch set and sync strategy

### 6.1 Principles

- Fork code lives in **new directories** that upstream never touches:
  `src/main/clauz3/`, `src/shared/clauz3/`, `src/renderer/src/components/clauz3/`,
  `docs/clauz3/`, and one workflow file, `.github/workflows/normalform-sync.yml`.
  New files do not conflict with upstream changes.
- Edits to upstream files are **seams**: a few lines that call into fork
  code. Each seam is one commit, named and numbered, and each is the
  smallest form of a hook we can propose upstream.
- No changes to upstream schemas (`GlobalSettings`, `Repo`, `BotSchema`); the
  fork keeps its own store (§1.3).

### 6.2 Patches

| # | Seam (upstream files touched) | What it does | Upstreamable as |
| --- | --- | --- | --- |
| P1 | `claude-structured-read-only-options.ts`, `claude-bot-session-options.ts`, the worker and chat launch option builders for Claude | Calls a session tool-policy provider (fork: `src/main/clauz3/session-policy.ts`) that may return SDK options (`tools`, `allowedTools`, `disallowedTools`, `strictMcpConfig`, `settingSources`, `settings`, `hooks`, extra `mcpServers`, `env`) or refuse | **`agent.session.before`**: the structured-session sibling of `agent.launch.before`. Enterprise lock-down and other policy plugins want this too. Covers Ask 4 and part of Ask 5. |
| P2 | `src/main/pi/rpc/launch/rpc-launch.ts`, `pi-extension-file.ts` | The same provider for Pi: extra extension files, tools off | the same hook (`agent.session.before`, Pi payload) |
| P3 | `spawn-agent-launch-plugin-hook.ts` | none if the spike can do terminal workers with a plugin that has `"onError": "deny"`; otherwise one call into `src/main/clauz3/terminal-launch.ts` | already upstream (`agent.launch.before`). Ask 5 (custom agent ids) removes the rewrite. |
| P4 | `agent-session-approval-subject.ts` (shared), the approval-card dispatch in `native-chat/prompts`, `NativeChatWorkerApprovals` feed | Registers an external approval subject kind and renders the fork's card component for it | **approval-provider contribution**: a plugin can supply pending approvals and a card renderer. Ask 2 in a more general form. |
| P5 | agent-status / sidebar "needs you" derivation, bot item status writer | A pending external approval marks the session and bot item as waiting on the owner | part of the approval-provider proposal |
| P6 | app-rail registry, settings navigation | Adds the Approvals page and Settings → clauz3 | plugin pages and settings pages (if upstream's plugin UI does not already cover this) |
| P7 | runtime RPC method registry (`src/shared/rpc-contract`) | Registers `clauz3.requests.{list,watch,decide}` for paired desktops and phones | **plugin RPC over pairing**: a plugin's methods reachable from paired clients, owner-only |
| P8 | mobile Needs-you list (`mobile/`) | Renders the shared card | follows P4 upstream |
| P9 | worker env assembly where the `ghAccount` token is injected | Diverts connector and `gh` tokens to the trusted runner for restricted sessions | "credential routing": a session can ask that credentials go to a sidecar instead of the agent |
| P10 | `worker-start` CLI spec | `--clauz3-mode` (raise-only) | general `--session-profile <id>` |

Expected footprint: P1, P2, P4 and P7 are 10–40 lines each in upstream
files. The rest are under 10 lines each.

### 6.3 Branches and the daily rebase

- `upstream` is a mirror of `stablyai/orca` `main`, fast-forward only. A bot
  updates it; nobody commits to it.
- `main` is `upstream` plus the patch stack: a linear series of commits, each
  with a trailer `Normalform-Patch: P<n>-<slug>` (fork-only code commits use
  `Normalform-Patch: fork-<slug>`). PRs into `main` are squash-merged, so
  each lands as one commit in the stack.
- Release tags: `nf-<yyyy-mm-dd>-<upstream short sha>` on every green
  rebase.

`.github/workflows/normalform-sync.yml` runs daily at 06:00 UTC, on demand,
and when a PR merges:

1. Fetch `stablyai/orca` `main`, fast-forward `upstream`.
2. `git rebase --onto upstream <previous upstream> main` with `rerere`
   enabled. The rerere cache is kept on a `rerere-cache` branch so that a
   conflict resolved once stays resolved.
3. Run `pnpm install --frozen-lockfile`, `pnpm typecheck`, the fork's tests
   (`vitest run src/main/clauz3 src/shared/clauz3 src/renderer/src/components/clauz3`),
   the upstream tests next to each seam (the colocated `*.test.ts` of every
   file in §6.2), and `pnpm lint` on the changed files. Phase 3 adds the
   card's component-fixture screenshots.
4. If everything is green, push `main` with `--force-with-lease`, tag it,
   and comment the range of upstream commits absorbed on the tracking issue.
5. If anything fails, leave `main` at the last green tag and open or update
   an issue labelled `sync-break`, naming the failing patch (from `git
   rebase` or `git bisect run` over the stack), the conflicting files and the
   upstream commits that touched them. Assign the issue to a fixer; an Orca
   worker can do it.

Upstream's own workflows stay in the tree unchanged. Workflows that need
upstream's secrets or runners are disabled in the fork's Actions settings,
not by editing files, which would mean another patch.

### 6.4 Order of upstream proposals

Each proposal comes with a working fork implementation and its tests, so the
upstream discussion is about the hook's shape and not about the idea.

1. **`agent.session.before`** (P1, P2). It has the widest value beyond
   clauz3 (lock-down, auditing, MCP injection), and is closest to an
   existing hook.
2. **Approval-provider contribution** (P4, P5). It includes the "never
   decided by an agent" property as a stated hook guarantee.
3. **Plugin RPC over pairing** (P7), owner-only.
4. **Task attachments for opaque signed data** (Ask 3), for #50.
5. **Credential routing** (P9).
6. **Custom agent definitions** (Ask 5) and **report the approve setting**
   (Ask 6).
7. `agent.tool.before` for more agents and remote hosts (Ask 4). It is
   defence in depth for `off`-mode sessions only, so it comes last.

When a hook lands upstream, the matching fork patch is replaced by fork code
that uses the hook, and the patch leaves the stack.

## 7. Phased plan

**Phase 0: fork plumbing.**
This design, the `upstream` mirror, `normalform-sync.yml`, patch trailers,
and the `sync-break` issue template.
*Accepted when:* the daily job has been green for 5 consecutive days; a
deliberately conflicting throw-away patch makes the job open a `sync-break`
issue that names it, and leaves `main` untouched.

**Phase 1: one restricted worker (the spike, hardened).**
A Claude terminal worker in a repo set to `worktree` runs restricted. Orca
supervises the approval service (local only), with decisions in the clauz3
web UI.
*Accepted when:* in a recorded transcript, the worker's attempts to run
`Bash`, `WebFetch`, and a `Write` outside the worktree are each refused;
`git push` to its own branch produces a card, and after approval a receipt
that names the session; the worker's environment contains neither
`CLAUZ3_APPROVAL_DECISION_TOKEN` nor the `gh` token (asserted by a test that
dumps the agent child's environment); an unsupported agent (Codex) in that
repo is refused at launch with the stated message.

**Phase 2: native-chat restriction and key custody.**
P1 and P2. `worktree` and `strict` for Claude and Pi chats. Keys in the
keychain. Request and decision tokens split. Policy bundles. clauz3 C1 (HTTP
`shown`) lands.
*Accepted when:* a native Claude chat and a native Pi chat in `strict` mode
can only call clauz3 and bookkeeping tools (checked against the SDK options
and the Pi tool list in unit tests); deleting the keychain entry rotates keys
and old receipts still verify with the archived verifying key; a decision
posted without `shown`, or with a stale `program_sha256`, is refused by the
service.

**Phase 3: native approvals panel (desktop).**
P4–P6. Inline card, coordinator feed, Approvals page, keyboard flow,
notifications.
*Accepted when:* for one request, the card's fields match the web card's
field for field (a test renders both from the same record); changing the
request after it is displayed makes the click fail with "changed after it
was shown"; Always allow is offered only for `profile_eligible` requests and
its confirmation names the scope; approve keys are inert for 750 ms after a
card appears (component test); component fixtures exist and screenshot in
light and dark.

**Phase 4: restricted bots.**
`strict` bots, the bookkeeping MCP server, the Slack backend over `orca
slack`, `clauz3-tools-linear` v0, rules → enforced policies, asker-scoped
policy (clauz3 C2 `require_human`, C3 attested asker).
*Accepted when:* a `strict` bot answers a Slack member with one
auto-approved reply in the asking thread; the same member asking it to merge
a PR produces an owner card that shows "asked by <member>", and never an
auto-decision; the owner's confirmed translation of "never force push"
auto-rejects a force-push program; the bot can still set its item status and
comment without a card.

**Phase 5: approval fatigue.**
Read-only auto tier, templated session rules, the remembered-rules page, and
per-session cards-per-hour.
*Accepted when:* over a week of dogfooding with two bots and three workers,
the owner sees at most 20% as many cards as in Phase 4 (measured from
receipts: decisions by kind); no program with a coverage gap was
auto-approved (query over receipts); revoking a remembered rule takes effect
on the next request.

**Phase 6: remote and mobile.**
P7, P8. A service per `orca serve` host. Desktop and phone decisions over
pairing. Restricted mode refused on bare SSH and WSL hosts.
*Accepted when:* a worker on a paired server is decided from the desktop and
from the phone; the server's keys are never present on the desktop or phone
(checked by inspecting their stores); decisions from an unpaired client are
refused.

**Phase 7: `stdlib:orca` and delegation.**
#49 v0 (local `dispatch`, `status`, `read_result`, `deny_prompt`), then
`--on` servers, then #50 ceilings with verifying keys exchanged at pairing.
*Accepted when:* a clauz3 program dispatches one worker to `lab-box` with a
ceiling of `gh.only_repo(X)` and `gh.never_actions(["merge"])`; that worker's
merge program is auto-rejected on `lab-box` and the rejection carries the
delegation id on both hosts; re-running the dispatching program replays the
recorded outcome and does not start a second worker.

**Phase 8: upstream.**
Propose §6.4 in order, one at a time, each with its fork patch as the
reference implementation.
*Accepted when:* each proposal has an upstream issue or PR with a decision.
For each accepted hook, the matching patch has left the stack.

## Changes needed in clauz3

| | Change | Needed by |
| --- | --- | --- |
| C1 | `POST /api/requests/{id}/decision` accepts `shown` and re-checks it under the signing lock (as `BridgeHost.decide_request` does) | Phase 2 |
| C2 | `require_human` policy rule kind | Phase 4 |
| C3 | Host-attested request fields (`asker`, session id, workspace id) set by the session host, part of `shown` and the receipt | Phase 4 |
| C4 | One service, many sessions: per-session policy bundle and per-workspace profile selection (SessionManager) | Phase 2 (minimal), Phase 6 |
| C5 | `stdlib:checks`, `clauz3-tools-linear`, an `orca`-CLI backend for the Slack layer, bookkeeping-aware `stdlib:orca` | Phases 1, 4, 7 |

## Open questions

1. Does upstream want `agent.session.before` to be able to *replace* the
   tool list (which `strict` needs), or only narrow it? Narrowing alone
   would be enough if "narrow to none plus these MCP servers" is allowed.
2. Should `worktree` mode allow `Read` outside the worktree for the agent's
   own skill files? Today, clauz3 skills come through `read_skill`, which is
   enough.
3. Bots use one long chat session. Does a mode change wait for the next chat,
   or does Orca restart the bot's chat on a change? (The proposal is the next
   chat, with a banner.)
4. Which `orca.yaml` keys should a committed file be trusted with? This
   document says tighten-only; a team may want shared auto-approve
   templates, signed by the repo's owners.
5. How does the sandbox for `stdlib:checks` behave on Windows? It is out of
   scope for v1, where restricted `worktree` mode on Windows hosts has no
   checks.
