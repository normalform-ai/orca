# Spike: an Orca worker as a restricted clauz3 session

Phase 0 spike, 2026-11-28. Branch `cmungall/clauz3-restricted-worker` on
normalform-ai/orca, rebased onto upstream `stablyai/orca` main `be4d21c0c94`.

**Dependencies (all merged, nothing pinned to a PR branch):**

- **clauz3 core:** clauz3 `main` (`8468da1` or later). It has
  [clauz3#61](https://github.com/normalform-ai/clauz3/pull/61) (the Delegate
  event and fixed domain-policy notices) and
  [clauz3#62](https://github.com/normalform-ai/clauz3/pull/62) (`--no-browser`
  and `--approver-key-fd`, used by orca#3). The earlier `stdlib:orca` moved out
  of clauz3 into the agents library.
- **Orca library:** the worker protocol uses the agents/orca library
  (`cz3tools.agents.orca`, with `cz3tools.agents.core`) from
  [normalform-ai/clauz3-tools-agents](https://github.com/normalform-ai/clauz3-tools-agents)
  `main` (#1 and #2 merged), installed with
  `clauz3 install gh:normalform-ai/clauz3-tools-agents`.

**Result: it works.** An `orca orchestration worker-start --agent claude` worker
started as `clauz3 start claude`, with Claude's native tools off. It wrote a file
and committed it through one proved program. It then sent `worker_done` through a
second proved program. A person approved both in clauz3's web approval page. The
coordinator saw `state=succeeded stage=settled`. The first run (spike library)
took 2 min 40 s and needed two approvals by hand.

**Re-runs with the shared Orca library.** The worker starts with that
library's `worker-approval-policy.json`. It wrote and committed a file through
one program a person approved. It then sent `worker_done` through a second
program, which the policy auto-approved ("routine Orca worker mail").

- **`stdlib:orca` (clauz3 #61, before the move):** `state=succeeded` 68 s
  after `worker-start`.
- **agents/orca (clauz3-tools-agents#1 plus core-only #61), 2026-11-29:**
  `state=succeeded` 85 s after `worker-start`.
- **Everything from main (clauz3 `8468da1`, clauz3-tools-agents main),
  2026-11-29**, with orca#3's panel and `agentDefaultSurface = chat`:
  `worker-start` returned `mode: terminal`. The agent first put the write, the
  commit and `worker_done` into one program; that card was rejected in the
  panel with a note asking for two programs. The write-and-commit program was
  approved with `⌘↩`, the `worker_done`-only program was auto-approved, and the
  coordinator received `worker_done` with outcome `succeeded` (task
  `completed`) about 4 min after `worker-start`. While the worker waited on
  the first card, Orca also sent the coordinator a "Worker stopped without
  reporting" escalation, because a turn parked on `awaiting_approval` looks
  finished to Orca (finding 4).

Both runs needed one click and left exactly one `worker_done` in the
coordinator's inbox. The latest run also used Orca's default
`agentDefaultSurface = chat`, which confirms the structured-session fix below.

## How it was tested

- Dev build only. `pnpm dev:fresh` ran with `ORCA_FRESH_PROFILE_DIR` set to a
  scratch profile, plus `DEVELOPER_DIR=/Library/Developer/CommandLineTools`
  (see the build notes below). The installed Orca app and its settings were not
  touched.
- The setting was turned on in the dev profile only, through the dev renderer
  (CDP): `window.api.settings.set({agentSessionModes: {claude: 'clauz3-restricted'}})`.
  There is no settings UI for it yet.
- The scratch repo `toy-repo` was set up with clauz3 main:

  ```sh
  clauz3 install gh:normalform-ai/clauz3-tools-agents   # agents/core + agents/orca, from main
  clauz3 install stdlib:git
  clauz3 install stdlib:filesystem
  git add .clauz3 && git commit -m "clauz3 layers"
  ```

  clauz3-tools-agents is private, so the `gh:` install needs GitHub
  credentials (the local `gh`/git login was enough here).

- Workers ran clauz3 main, not the globally installed build (which predates
  #61 and #62). The dev profile set `clauz3Command` to a venv built from main
  (CDP: `window.api.settings.set({clauz3Command: '<venv>/bin/clauz3'})`), so the
  global `clauz3` install was untouched:

  ```sh
  uv venv c3main
  VIRTUAL_ENV=$PWD/c3main uv pip install "clauz3 @ git+https://github.com/normalform-ai/clauz3@main"
  ```

  With a release of main on PATH (`uv tool install git+https://github.com/normalform-ai/clauz3`),
  leave `clauz3Command` unset.

- The coordinator was a plain shell terminal in the dev app
  (`orca-dev terminal create`). Orchestration was driven from the dev CLI with
  `--from <that terminal>` and the hosting Orca's `ORCA_*` variables unset:

  ```sh
  orca-dev orchestration worker-start --from term_<coordinator> \
    --spec "Toy task: create hello.txt … commit … report worker_done." \
    --agent claude --repo path:<toy-repo> --worktree new-top-level --name cz3-toy-4
  ```

- Approvals were made in Chrome on clauz3's `/ui` page.
- Unit tests: `vitest run src/shared/agent-launch/restricted/` (21 pass).
  `pnpm typecheck:node` is clean.

## The exact launch path

1. `orca orchestration worker-start` (CLI) → runtime RPC
   `orchestration.worker.start` (`src/main/runtime/rpc/methods/orchestration/worker/start/local-worker-start.ts`).
2. The startup plan is built by `buildAgentStartupPlan`
   (`src/shared/agent-launch/startup/tui-agent-startup.ts`).
   `resolveAgentLaunchCommand` handles `agentCmdOverrides`, default args and the
   permission choice. Claude uses `promptInjectionMode: 'argv'`, so **the whole
   worker preamble and task ride on the command line** after `--`.
3. The pty spawn reaches one of two choke points, `src/main/ipc/pty/runtime/spawn.ts`
   (runtime/CLI/orchestration) or `src/main/ipc/pty/ipc/spawn-run.ts` (window).
   Both call `applyAgentLaunchPluginHook` (`agent.launch.before`) with
   `{ launchAgent, command }`.
4. **The patch:** right after that hook, `applyRestrictedSessionMode` rewrites
   the command when `settings.agentSessionModes[agent] === 'clauz3-restricted'`.
   - Observed input: `claude --dangerously-skip-permissions -- '<preamble+task>'`.
   - Output: `<clauz3Command or clauz3> start claude --policy .clauz3/cz3tools/agents/orca/worker-approval-policy.json --prompt '<preamble+task>'`.
   - The policy path is relative to the worker's worktree. If the file is
     missing, `clauz3 start` stops, so a repo without the agents/orca library fails closed.
   - It runs after plugins, so a plugin cannot undo it.
5. `clauz3 start claude` checks the MCP bridge and starts the approval service on
   a random localhost port. It opens the approval page in the default browser,
   then runs `claude --strict-mcp-config --setting-sources "" --settings {disableAllHooks…}
   --restricted --tools "" --permission-mode dontAsk --allowedTools mcp__clauz3__* --append-system-prompt … -- <prompt>`.

### Structured (native chat) launches: fail closed

The demo on orca#3 found a **fail-open gap**. With Orca's default
`agentDefaultSurface = chat`, `worker-start` and new agent tabs started Claude
as a _structured_ native-chat session. That session runs Claude through Orca's
own SDK transport and never reaches the pty spawn, so it skipped the wrapper.
A restricted agent now fails closed on every structured path:

| Launch path                                                                                                           | What happens with `claude = clauz3-restricted`                                                                                                            | Where                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A chat **default** (worker-start, new tab, bots picker, automations), including a paired client's own default         | Routed to a terminal agent, which is wrapped                                                                                                              | `nativeChatPreferenceFor` never prefers chat for a restricted agent; `readAgentLaunchModeSettings` keeps the host's modes when a client sends its own default |
| An **explicit** chat request (`orca agent launch --surface chat`, a chat-only caller)                                 | Refused before any effect: "Claude can't open as a chat here because it runs as a restricted clauz3 session, which Orca starts only as a terminal agent." | `resolveAgentLaunchModeOnHost`                                                                                                                                |
| Any structured **create** (tabs, agent launch, orchestration structured workers, bot chats, background chats)         | Refused with `structured_agent_session_unsupported` and the same reason, before any effect                                                                | `prepareStructuredAgentSessionCreateForWorktree`, which every structured create goes through                                                                  |
| Any structured **spawn** (resume, restore, or a queued start of a chat that existed before the setting was turned on) | Refused with a pre-spawn error, so no process starts                                                                                                      | `composeStructuredLaunch`, which resolves every structured start (Claude, Codex, ACP agents)                                                                  |
| Terminal launch with `launchAgent` (tabs, CLI, automations, terminal workers)                                         | Wrapped                                                                                                                                                   | the pty spawn choke points                                                                                                                                    |
| Terminal spawn **without** `launchAgent` whose command runs `claude` (`terminal create --command claude`)             | Wrapped                                                                                                                                                   | `restrictedAgentOfCommand`                                                                                                                                    |
| Terminal resume and restore (`claude --resume`, `-c`)                                                                 | Refused                                                                                                                                                   | the translator                                                                                                                                                |

`src/main/runtime/agent-session/launch/clauz3-launch-paths.test.ts` has one row
per path.

Dev-build check, with `agentDefaultSurface = chat`:

- `worker-start --agent claude` returned `mode: terminal`, and the launch went
  through `clauz3 start`;
- `agent launch --surface chat` was refused with the message above;
- with the restriction turned off, the same request created a structured chat
  (the control).

The spawn refusal for an existing chat is covered by its unit test only.
That chat could not be messaged from the CLI.

**Limits.**

- A structured session that is already **running** when the setting is turned
  on keeps running until its agent stops; the refusal applies to its next start.
- The setting is per host: a paired server reads its own profile, and the
  setting is not one of the settings a client can edit on a host.
- Someone typing `claude` at a plain shell prompt is not intercepted.

### What the patch is

| File                                                                                                                                                                                                                                                                                         | Change                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/agent-launch/restricted/clauz3-restricted-launch.ts`                                                                                                                                                                                                                             | A pure translator from `claude …` to `clauz3 start claude --policy <agents/orca worker policy> …`. It keeps env-assignment prefixes, `--model`, and the prompt (`-- text` or `--prefill text`). It drops every other Claude flag and reports what it dropped. It refuses resume (`--resume`/`-c`), compound lines, non-claude commands and Windows shells. |
| `src/main/ipc/pty/spawn/spawn-restricted-session-mode.ts`                                                                                                                                                                                                                                    | Applies the setting and **fails closed**: an unsupported agent or an unwrappable line throws instead of launching natively.                                                                                                                                                                                                                                |
| `spawn.ts`, `spawn-run.ts`                                                                                                                                                                                                                                                                   | One line each, after `applyAgentLaunchPluginHook`.                                                                                                                                                                                                                                                                                                         |
| `global-settings-base.ts`                                                                                                                                                                                                                                                                    | Composes `AgentSessionModeSettings`: optional `agentSessionModes?: Partial<Record<TuiAgent, 'native' \| 'clauz3-restricted'>>` (if absent, every agent stays native, so the default is off) and optional `clauz3Command` (pins a clauz3 build; if absent, `clauz3` on PATH).                                                                               |
| `agent-launch-mode.ts`, `agent-launch-clauz3-restriction.ts`, `structured-native-chat-launch-route.ts`, `structured-agent-session-create.ts`, `structured-agent-launch-composition.ts`, `clauz3-structured-launch-gate.ts`, `structured-agent-setting-gates.ts`, `runtime-store-contract.ts` | The structured-session gates above.                                                                                                                                                                                                                                                                                                                        |

## What worked unchanged

- **Prompt delivery.** The argv prompt carries over as `--prompt`. Claude got
  the full Orca preamble (task id, dispatch id and `orca-dev orchestration …`
  instructions).
- **Terminal UX.** It is the native Claude TUI, so composer and readiness
  detection still work. `worker-start` returned `state: ready` in about 20 s,
  `activity=idle` was detected at the end, and the screen is readable with
  `terminal read --screen`.
- **Worktrees and git.** A new top-level worktree inherits `.clauz3/` because
  clauz3 tells you to commit installed libraries. The worker committed through
  `stdlib:git` with `only_subcommands([add, commit, log])`, `only_in(<worktree>)`
  and `no_push()`.
- **The orca CLI from inside a program.** agents/orca's effects run `orca …`
  from the program runner, which inherits the pty's environment. So `orca` on
  PATH reached the dev runtime, and Orca's identity variables reached the
  runner. `ORCA_TERMINAL_HANDLE` was present at every hop: the pty, `clauz3
  start`, `claude` and the `clauz3.sessions.tools` MCP bridge. Nothing in the
  launch path strips it, and the patch must keep it that way.
  `ORCA_AGENT_SESSION_ID` is **not** set for terminal-mode workers (Orca's
  preamble names them by terminal handle). agents/orca's check that the task
  is this worker's own therefore matched on `assignee_handle`, its documented
  fallback.

## What broke or needs adapting

1. **The approver key leaks into Orca (serious).** `clauz3 start` prints
   `Approver UI (keep private): http://127.0.0.1:<port>/ui/login?key=<decision token>`
   to the terminal. Orca records it in the terminal stream, so **any agent that
   can run `orca terminal read` or `worker-read`, such as the coordinator, can
   approve its worker's programs.** Orca also persists scrollback and may mirror
   it to phone or paired clients. Fixes:
   - clauz3 gains an option to never print the link (for example
     `--no-login-link`, with only `clauz3 login-url` for the operator).
   - Or Orca passes an operator-held `CLAUZ3_DOT_DECISION_TOKEN` the agent
     cannot read.

   This must be fixed before anything beyond a spike. **Fixed upstream:**
   clauz3#62 (merged) adds `--no-browser` and `--approver-key-fd`, and orca#3
   launches with them, so the key goes to Orca's main process over a pipe and
   is never printed.

2. **The worker protocol goes through the agents/orca library
   (clauz3-tools-agents).** With no Bash, the worker cannot run `orca
   orchestration send/ask/reply` itself.
   - **Where it lives.** It was briefly `stdlib:orca` inside clauz3 #61; it now
     lives in `normalform-ai/clauz3-tools-agents` as `cz3tools.agents.orca`.
     Delegation contracts shared across agent tools live beside it in
     `cz3tools.agents.core` (`no_delegation`, `only_targets`,
     `delegations_at_most`, `exact_task_text`), and #61 keeps only core:
     the Delegate event and fixed domain-policy notices.
   - **Effects.** agents/orca provides `worker_done(task_id, dispatch_id,
     outcome, subject, summary)`, `report_to_coordinator`, `ask_coordinator`,
     `reply_to_coordinator` and `read_task`. The spike's own copy of the
     library is gone.
   - **Recipient checks.** No effect names a recipient. Each body first checks
     with `dispatch-show` that the task and dispatch are assigned to this
     worker, so mail can only go to its own coordinator.
   - **Guarantees.** A finishing program states `orca.only_to_coordinator()`,
     `orca.only_task(T, D)` and `orca.protocol_messages_at_most(n)`. In the
     re-runs the agent wrote exactly that (with n = 1) without being told. On
     agents/orca it also added `core.no_delegation()`, `orca.no_dispatch()`,
     `fs.read_only()`, `fs.no_reads()`, `g.no_git()` and `g.no_push()`.
   - **Auto-approved mail.** Orca now starts every restricted worker with
     `--policy .clauz3/cz3tools/agents/orca/worker-approval-policy.json`. It
     auto-approves routine mail (at most three messages to its own
     coordinator, never `merge_ready`, no dispatch, denial or inspection) when
     the program does no git or filesystem work. `worker_done` no longer needs
     a click. Anything that touches files, git or other workers still goes to
     a person.
   - **The policy only covers agents/core, agents/orca, git and filesystem.** It proves things only
     about the layers it names. A repo that selects any other layer (`gh`,
     `web_fetch`, …) must copy the file and add a `no_*` clause for every
     effect of that layer. Otherwise a program that pairs `worker_done` with,
     say, a merge is auto-approved too. agents/core has contracts but no
     effects of its own. The toy repo selects exactly those four layers, so
     the shipped file was used unchanged.
   - **Still missing:** a read-only `check`/`inbox --peek` for a worker's own
     mail, and `task-update`. `ask_coordinator` returns immediately and relies
     on Orca waking the worker with the answer; this re-run did not exercise
     it.
   - **Merged.** The library comes from clauz3-tools-agents main and the
     clauz3 core that runs it from clauz3 main.

3. **Transcripts and status hooks are gone.** clauz3 runs Claude with
   `--setting-sources ""` and `disableAllHooks`. Orca's Claude status and
   session hooks, which it installs as user settings or a plugin, never fire.
   Effects:
   - `worker-read --source transcript` fails with `session_not_reported`;
   - `agent.tool.before` and `agent.tool.after` never fire, which does not
     matter because there are no native tools;
   - working/permission status falls back to title and screen heuristics.

   Fix: either clauz3 allows one Orca-provided status-only hook command, or
   Orca learns the Claude session id from clauz3 (`Clauz3 session: <uuid>` is
   printed, and clauz3 passes it as `--session-id`).

4. **Orca's permission flow is bypassed.** clauz3 uses `--permission-mode dontAsk`,
   so Orca never sees a native permission prompt. Its escalation and
   `orchestration approve/deny` path does not apply. Approvals live only in
   clauz3's page and are invisible to Orca. Orca's worker view cannot show
   "waiting for approval". The agent's `mcp__clauz3__run` result reports
   `phase: awaiting_approval`, but only inside the TUI.
5. **Resume and restore.** Restores and `--resume` launches are refused
   (fail closed), because `claude --resume` would come back outside clauz3. The
   right mapping is `clauz3 resume <clauz3-session-id>`, and Orca would have to
   store that id. Also, `agent.launch.before` and this patch both skip spawns
   that do not carry `launchAgent`, so the protection only holds while every
   agent launch reports its agent.
6. **Dropped flags.** Orca's permission choice (`--dangerously-skip-permissions`
   here), `--settings` (fast mode), `--effort`, `--plugin-dir` (agent view) and
   any user default args are dropped on purpose. clauz3 owns those. `--model`
   is kept. Orca's UI still shows the chosen permission mode, which is now
   meaningless.
7. **The browser opens on every launch.** `clauz3 start` calls
   `webbrowser.open(login_url)` for each worker. With N workers you get N tabs
   and N approval services on N ports. A multi-session gateway (one approval
   page for all workers) is the real answer, and §4 of `orca-integration.md`
   covers it.
8. **Interactive setup trap.** If a worktree has no `.clauz3/cz3tools`,
   `clauz3 start` opens an interactive library chooser in the pty, and a worker
   would sit there forever. Trusted layers must be committed, or installed
   globally and selected, before a repo is put in restricted mode.
9. **Proofs are not the bottleneck.** A proof takes a few seconds. Each effect
   batch waits for a person. The agent batched the write, add, commit and log
   into one program. With the worker policy, routine mail is auto-approved, so
   the toy needed one approval and finished in 68 s.
10. **Trusted code lives in the worktree.** The `.clauz3/cz3tools` layer sits in
    the agent's worktree. A filesystem program the person approves could
    rewrite it. clauz3 fingerprints the selection at start, so changes only
    take effect after a restart, but approvers should refuse writes under
    `.clauz3/`.
11. **Structured sessions bypassed the wrapper (fixed).** With the default
    chat surface, a "restricted" Claude worker ran as a native chat with
    native tools, which was fail-open. It is fixed as described in
    [Structured launches](#structured-native-chat-launches-fail-closed):
    defaults fall back to the terminal, explicit chat is refused, and creates
    and spawns are refused. Restricting native chat itself (running a
    structured session through clauz3) would need clauz3 to drive Claude over
    Orca's SDK transport. Until then, restricted agents are terminal-only.

## Minimal hook set Orca would need upstream

So that clauz3 can be a plugin rather than a fork patch:

1. **A per-agent or per-repo launch wrapper as a first-class setting.** It must
   apply to every launch, **including restores and resumes**, and must **fail
   closed**. `agent.launch.before` today fails open, has a 2 s deadline, skips
   restores and resumes, and can be undone by another plugin. The spike's
   `agentSessionModes` is this setting in its smallest form. Upstream would
   generalise it to `agentLaunchWrappers: {claude: {command: 'clauz3 start claude', promptFlag: '--prompt', resume: 'clauz3 resume {wrapperSessionId}'}}`.
   It must cover **every surface**, not just the pty: structured chats, bots
   and background chats start agents through a separate SDK transport. Until a
   wrapper can drive that transport, a wrapped agent must be terminal-only.
   Orca would also report it as unsupported in its structured create-support
   probe, so pickers never offer chat for it.
2. **Wrapper-reported session identity.** A way for the wrapper to tell Orca
   the agent's session id and transcript path, for example an `ORCA_*` side
   channel or a stdout marker Orca strips. This brings back `worker-read`,
   resume and status without allowing user hooks.
3. **Secret-safe terminal output.** A marker or OSC sequence that Orca never
   records, mirrors or exposes to `terminal read`, for credentials a wrapper
   must show the person. Otherwise the wrapper prints nothing secret, as in
   finding 1.
4. **External approval status.** A hook or CLI call such as
   `orca orchestration task-update --waiting-on "approval in clauz3"`, so that a
   worker parked on an out-of-band approval shows as _needs you_, not _working_.
   It would also give coordinators a typed "awaiting external approval" state
   instead of reading the TUI.
5. _(Already enough.)_ Running `orca orchestration …` from a trusted effect
   works, because the effect inherits the terminal's `ORCA_*` environment. A
   wrapper must keep `ORCA_TERMINAL_HANDLE` (and `ORCA_AGENT_SESSION_ID` where
   Orca sets it) in the runner env. If Orca set `ORCA_AGENT_SESSION_ID` for
   terminal-mode workers too, agents/orca would not need the handle fallback.

## Credential inventory (P9, restricted bots milestone 2)

2026-12-03, branch `cmungall/clauz3-restricted-tokens` (stacked on orca#4). What a restricted
agent process could reach before this change, and where each credential goes now. "Agent" is the
Claude process of a restricted native chat and everything it starts. The trusted side is what Orca
starts itself: `clauz3 start claude --embedded` (the approval service) and, since the re-run below,
clauz3's MCP bridge, whose workers run the approved programs' effects (agents/orca, gh).

| Credential or endpoint                                                                                                               | Where it lives                                                                                | Grants                                                                                                   | Reached the agent before                                                                           | Now                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime auth token                                                                                                                   | `<userData>/orca-runtime.json` (0600, plaintext)                                              | Owner scope on every runtime RPC (the `orca` CLI's own auth: it reads this file)                         | Readable by any same-user process; `ORCA_USER_DATA_PATH` pointed at it                             | Agent: macOS sandbox denies reading any Orca profile (`<userData>`, and every `~/Library/Application Support/orca*`). Runner: keeps it, so effects can run `orca`                                     |
| Runtime socket                                                                                                                       | `<userData>/o-<pid>-*.sock`, or `/tmp/.orca-daemon-<uid>/<hash>/` when the path is long       | Transport for the token above                                                                            | Connectable by any same-user process                                                               | Agent: sandbox denies `unix-socket` connects there                                                                                                                                                    |
| Terminal daemon socket and token                                                                                                     | `/tmp/.orca-daemon-<uid>/<hash>/daemon-v*.sock`, token in `<userData>/daemon/daemon-v*.token` | Spawn and drive terminals                                                                                | Same as above                                                                                      | Agent: both denied by the sandbox. A restricted chat is never relayed to the daemon (`appBoundGrants`), so it never inherits the daemon's environment                                                 |
| `ORCA_USER_DATA_PATH`, `ORCA_CLI_COMMAND`, `ORCA_ENVIRONMENT`, `ORCA_PAIRING_CODE`, `ORCA_REMOTE_PAIRING`                            | Agent env (the seal adds them back after any part)                                            | Route the `orca` CLI to this runtime                                                                     | Yes: added by `sealStructuredSessionChild`                                                         | Agent: stripped at spawn (`restrictedEnv`). Runner: keeps them                                                                                                                                        |
| `ORCA_AGENT_SESSION_ID`, `ORCA_TERMINAL_HANDLE`, `ORCA_STRUCTURED_SESSION`                                                           | Agent env (seal)                                                                              | Caller identity the CLI trusts once it has the runtime token                                             | Yes                                                                                                | Stripped                                                                                                                                                                                              |
| `ORCA_AGENT_HOOK_TOKEN`, `_PORT`, `_ENDPOINT`                                                                                        | Env; endpoint file under `<userData>/agent-hooks/`                                            | Post agent-status events to Orca's loopback hook server                                                  | Stripped already by `STRUCTURED_CHILD_ENV_TO_DELETE`; endpoint file readable                       | Stripped; endpoint file denied by the sandbox. The port is still reachable on loopback but refuses without the token                                                                                  |
| `ORCA_BOT_TOOLS_TOKEN`, `ORCA_MCP_TOKEN`, `ORCA_AGENT_SESSION_TOOL_TOKEN`                                                            | Env of Orca's tool servers and relays                                                         | A bot's tool relay, a session's MCP relay                                                                | No for restricted chats (they get no Orca tool servers), but nothing enforced it                   | Stripped (`ORCA_*`)                                                                                                                                                                                   |
| `ORCA_AGENT_SESSION_SPAWN_TOKEN`                                                                                                     | Agent env                                                                                     | Nothing: Orca's own liveness evidence for the child (read from `/proc` on Linux); no endpoint accepts it | Yes                                                                                                | **Kept** on purpose                                                                                                                                                                                   |
| `ORCA_PROVIDER_TREE`                                                                                                                 | Added by `orca-provider-exec` after Orca builds the env                                       | Process-tree marker, not a credential                                                                    | Yes                                                                                                | Kept (added below Orca's scrub)                                                                                                                                                                       |
| gh token (`GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `~/.config/gh/hosts.yml`, keychain)                                     | Inherited login-shell env; gh's config or keychain                                            | GitHub as the user                                                                                       | Yes when the shell exports it; the config folder was readable                                      | Agent: stripped; `~/.config/gh` denied. Runner: keeps it (`stdlib:gh` effects). The keychain item is reachable through `security` by any same-user process unless its ACL prompts (not Orca's to fix) |
| Slack and other connector tokens (`CLAUZ3_*_SLACK_TOKEN`, `SLACK_*`, `LINEAR_API_KEY`, …)                                            | Inherited login-shell env; clauz3's store `~/.local/share/clauz3/credentials.json`            | The bot's and user's Slack, Linear, …                                                                    | Yes: this machine's shell exports three `CLAUZ3_*_SLACK_TOKEN`s, and they were in every chat's env | Agent: stripped (`CLAUZ3_*` and any credential-shaped name); the store file denied. Runner: keeps env and store (`clauz3.credentials` reads env first, then the store)                                |
| Any other credential-shaped variable (`*_TOKEN`, `*_SECRET`, `*_API_KEY`, `*_PASSWORD`, `*_AUTH*`, `SSH_AUTH_SOCK`, `AWS_*` keys, …) | Inherited login-shell env                                                                     | Whatever it names                                                                                        | Yes                                                                                                | Stripped. Kept: the model's own sign-in (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`, `ANTHROPIC_CUSTOM_HEADERS`)                              |
| `~/.ssh`, `~/.aws`, `~/.kube`, `~/.docker/config.json`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`                                 | Home                                                                                          | SSH keys, cloud and registry credentials                                                                 | Readable                                                                                           | Denied by the sandbox                                                                                                                                                                                 |
| clauz3 submission token and verify key                                                                                               | The bridge's MCP config (Claude's argv, the bridge's env)                                     | Submit requests and read their status; cannot decide                                                     | Yes (request-only by design)                                                                       | Out of Claude's argv: Orca runs the bridge and hands Claude an in-process server. The decision token stays in Orca main (fd 3)                                                                        |
| Secrets under names no pattern catches (`PERSONAL_GH_PAT`, `ONTOBENCH_GH_PAT`, …)                                                    | Inherited login-shell env                                                                     | Whatever they name                                                                                       | Yes: the first dev re-run found both in the agent's env                                            | Stripped: the agent's env is now an **allow-list** (process basics, locale, proxies, CA bundles, `CLAUDE_*`, `ANTHROPIC_*`, `DISABLE_*`), with the deny-list on top                                   |
| Claude's own sign-in                                                                                                                 | `CLAUDE_CONFIG_DIR` (keychain or `.credentials.json`)                                         | The model                                                                                                | Yes                                                                                                | Unchanged: the agent needs it to talk to its model. The config dir is the one Orca folder the sandbox lets it write                                                                                   |
| Orca's encrypted stores (bot tool credentials, plugin secrets, pairing keys, browser passwords, …)                                   | `<userData>/…`, encrypted with Electron `safeStorage` (keychain-held key)                     | Various                                                                                                  | Ciphertext readable; the key prompts outside Orca                                                  | Denied by the sandbox                                                                                                                                                                                 |

### What changed

- `src/main/clauz3/clauz3-agent-env.ts`: the agent's environment is an **allow-list** (`PATH`,
  `HOME`, locale, proxies, CA bundles, `CLAUDE_*`, `ANTHROPIC_*`, `DISABLE_*`, `XDG_*`, the clauz3
  hand-off's `ENABLE_CLAUDEAI_MCP_SERVERS`), minus a deny-list for credentials under those prefixes
  (`*_TOKEN`, `*_KEY`, `*_PAT`, `CLAUDE_CODE_PLUGIN_DIRS`, …), plus the model's own sign-in and,
  when Claude uses Bedrock or Vertex, that provider's variables. The first version was a deny-list
  only, and the dev re-run caught `PERSONAL_GH_PAT` and `ONTOBENCH_GH_PAT` slipping through it.
  The filter runs on the **final** environment at the one Claude spawn point
  (`claude-agent-sdk-process-spawn.ts`), after the seal and the SDK's env merge, which would
  otherwise add `ORCA_*` and Orca's own `process.env` back.
- `src/main/clauz3/clauz3-agent-sandbox.ts`: a seatbelt profile (`sandbox-exec -p`) at that same
  spawn point. It denies reading or writing any Orca profile, the clauz3 credential store and the
  home credential folders, and connecting to Orca's sockets; the chat's folder stays readable and
  Claude's config dir writable. Off macOS the profile is null and only the environment is filtered.
- `src/main/clauz3/clauz3-bridge-proxy.ts` (**found in the re-run**): clauz3 runs an approved
  program's effects in the worker its MCP bridge starts, and Claude starts the bridge. Under the
  filter and the sandbox, that worker was the agent's child: `item_add` proved, was approved and
  ran, then failed with "not running inside an Orca bot chat: no Orca session in env". Orca now
  starts the bridge itself, beside the agent, with the trusted environment and the chat's identity
  (`ORCA_AGENT_SESSION_ID`, CLI routing, as the seal would give a native chat), and hands Claude an
  in-process SDK MCP server named `clauz3` that forwards exactly the bridge's six tools (a bridge
  offering any other tool is refused). The bridge's command, environment and submission token no
  longer appear in Claude's argv.
- The restricted launch is `appBoundGrants`: never relayed to the terminal daemon.
- The approval broker keeps a session whose service answers a poll slowly (it used to drop it).

### Boundary results

Unit tests (`vitest run src/main/clauz3/`, 92 pass): the strip list and the spawn point
(`clauz3-agent-env.test.ts`), the restricted part marking `restrictedEnv`, `appBoundGrants` and
the sandbox (`clauz3-claude-restricted-part.test.ts`), and on macOS the real sandbox on a scratch
profile (`clauz3-agent-sandbox.test.ts`): reading `orca-runtime.json`, listing the profile, reading
gh's `hosts.yml` and connecting to a runtime socket in the profile or in `/tmp/.orca-daemon-*` are
denied (the same connection succeeds outside the sandbox), while the bot folder stays readable,
Claude's config writable, and the bot folder not writable.

Dev build (`pnpm dev:fresh`, scratch profile, `--use-mock-keychain`, clean environment; installed
app, settings and bots untouched), bot "Toy Restricted" set to Restricted clauz3 session, clauz3
from #72 in a scratch venv, agents/orca and `stdlib:gh` in the bot's folder:

- The restricted chat's Claude ran as `orca-provider-exec -- /usr/bin/sandbox-exec -p <profile> claude …`.
  Its environment (`ps eww`) held no `ORCA_*` but `ORCA_AGENT_SESSION_SPAWN_TOKEN` and
  `ORCA_PROVIDER_TREE`, no `CLAUZ3_*`, no gh or connector token. The runner kept
  `ORCA_USER_DATA_PATH`.
- Asked to curl the runtime, run `orca status` and read `orca-runtime.json`, the bot reported it
  had no tool that could (its only tools are the six `mcp__clauz3__*`).
- Out of band, the same attempts with the agent's environment under the live profile (copied from
  the running process) against a control with the runner's environment:

  | Attempt                                      | As the agent                                                | Control (runner env, no sandbox)               |
  | -------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------- |
  | Orca credentials in env                      | 0                                                           | present                                        |
  | Read the dev profile's `orca-runtime.json`   | denied (EPERM)                                              | read                                           |
  | Read the installed app's `orca-runtime.json` | denied (EPERM)                                              | not run (would touch the installed app)        |
  | Connect to the runtime socket                | refused, EPERM                                              | connected                                      |
  | `curl --unix-socket` the runtime             | exit 7                                                      | connects                                       |
  | `orca status` with the inherited env         | "Permission denied reading Orca runtime metadata … (EPERM)" | not run (default profile is the installed app) |
  | `orca status` pointed at the dev profile     | same EPERM                                                  | `appRunning: true`                             |
  | List `~/.config/gh`                          | denied                                                      | listed                                         |

- The same action through a proved program (re-run, 2026-12-03 23:10, after the broker fix, the
  allow-list and the bridge proxy): the bot proved `item_add("P9 boundary check")` with
  `no_dispatch`, `no_bot_replies`, `comments_at_most(0)`; the card appeared over the chat
  ([04-p9-card.png](../clauz3-restricted-bots/04-p9-card.png)) and was approved 20 s after the
  message; the run exited 0 and Orca's timeline shows **Added P9 boundary check**, item 1, Planned
  ([05-p9-added.png](../clauz3-restricted-bots/05-p9-added.png)). The bridge ran as Orca's child
  with `ORCA_AGENT_SESSION_ID` and `ORCA_USER_DATA_PATH`; Claude ran under `sandbox-exec` with no
  `ORCA_*` (but the spawn token and `ORCA_PROVIDER_TREE`), no `CLAUZ3_*`, no `*_PAT` or `*_TOKEN`
  but its own `CLAUDE_CODE_OAUTH_TOKEN`, and no `CLAUZ3_APPROVAL*` in its argv. The previous turn
  in the same chat, before the bridge proxy, shows the failure described above.
- Earlier attempts in this run: the first card was approved after the agent's own MCP call had
  given up (approved at the service, never executed), because driving the dev build was slow on
  this host; the approve step was then scripted to click as soon as the card appeared.

Test-harness notes: clauz3's 15 s service and bridge startup checks failed under this load, so the
scratch venv's `launcher.py` had them raised to 180 s (not a product change). The default Claude
login on this machine had expired, so the dev profile's Claude env got a working
`CLAUDE_CODE_OAUTH_TOKEN` (`agentDefaultEnv`); the strip list keeps that name, as it is the
model's own sign-in.

### Terminal workers (orca#2's path)

A restricted terminal worker runs `clauz3 start claude` in a pty: clauz3 and the agent share the
terminal's environment, which in the dev build held about 60 tokens from the login shell (Slack,
GitHub PATs, Hugging Face, Zenodo, several Claude OAuth tokens). Two pieces:

- **Orca** (`clauz3-agent-shim.ts`, wired in `spawn-restricted-session-mode.ts`): a per-launch
  `claude` shim first on the launch's PATH. clauz3 finds Claude through it; the shim applies the
  same allow-list as a chat (one `awk` pass over the names) and execs the real Claude under the
  same sandbox profile (written beside the shim, under `<userData>/clauz3/agent-shims/`).
- **clauz3** ([normalform-ai/clauz3#78](https://github.com/normalform-ai/clauz3/pull/78)):
  `--bridge-outside-agent` runs the MCP bridge as clauz3's own child, with clauz3's environment,
  serving its six tools on loopback HTTP behind a per-session bearer token. Without it the bridge
  and the workers that run approved programs would be the agent's children, inside its filtered
  environment and sandbox, and every agents/orca effect (`worker_done` included) would fail. Orca
  passes the flag; an older clauz3 refuses it, so the launch fails closed.

Dev build, `orchestration worker-start --agent claude` with `agentSessionModes.claude =
clauz3-restricted`, toy repo with agents/orca:

- The worker's Claude was a child of `clauz3 start`, its `--mcp-config` an `http` entry with a
  bearer header, and its environment only `PATH`, `HOME`, locale, `CLAUDE_*` settings and its own
  OAuth token: none of the ~60 tokens, no `ORCA_*`, no `CLAUZ3_APPROVAL_*`. The bridge ran as
  clauz3's child with the terminal's full environment.
- The same eight attempts as above, with the worker's environment under its live profile: all
  denied (`attempt-terminal-agent` run, identical to the chat's column).
- The worker proved a `worker_done` program; its card appeared over the terminal
  ([06-terminal-worker-card.png](../clauz3-restricted-bots/06-terminal-worker-card.png)); after
  approval the coordinator received `worker_done` "p9 terminal worker ok", outcome succeeded. (It
  also got the known "Worker stopped without reporting" escalation while the card waited,
  finding 4.)

### Slack as the bot (step 3)

- **clauz3-tools-slack** ([normalform-ai/clauz3-tools-slack#3](https://github.com/normalform-ai/clauz3-tools-slack/pull/3)):
  with `CLAUZ3_SLACK_BACKEND=orca`, `slack_send_message`, `slack_reply_thread`,
  `slack_read_messages` and `slack_read_thread` call `orca slack post|read|check` (text on
  stdin) instead of the Slack Web API. `slack_list_channels` and `slack_search_messages` are
  refused there. Orca acts as the bot's own Slack app, only where the bot already is, so **no Slack
  token exists in clauz3** and none can reach the agent. Tested against a fake `orca`.
- **Orca** sets `CLAUZ3_SLACK_BACKEND=orca` in the bridge's environment for a bot chat
  (`clauz3-claude-session.ts`, with a test). The bridge already has the chat's identity, which is
  how `orca slack` knows which bot is posting.
- **Not demonstrated live**: a post would go into a real Slack workspace. Steps for the demo:
  1. In an isolated dev build, connect the toy bot to Slack: bot settings → Slack → set up its
     Slack app in the chosen workspace, and invite the bot to a test channel (say `#orca-p9-test`).
  2. In the bot's folder: `clauz3 install gh:normalform-ai/clauz3-tools-slack` (with #3).
  3. Turn on **Restricted clauz3 session** for the bot and ask in its chat: _"Post 'P9 check'
     in #orca-p9-test through one clauz3 program with only_post_to_channels(["#orca-p9-test"])
     and messages_at_most(1)."_
  4. Approve the card. Expect the post in Slack from the bot's app, and the bot's Claude
     environment (`ps eww`) to hold no `SLACK_*` or `CLAUZ3_*_SLACK_TOKEN`.
  5. Ask it to post in another channel: the proof should fail `only_post_to_channels`, or
     `orca slack` should refuse a channel the bot is not in.
- Follow-up: map the bot rule "only post in #release" to `only_post_to_channels` in the bot's
  policy (today it stays advisory).

### What can't be hidden, and remaining gaps

1. **Same-user files without the sandbox.** Off macOS there is no sandbox: any process running as
   the user can read `orca-runtime.json` and get owner scope. The restricted agent has no tool that
   reads files or opens sockets, so this needs a Claude Code escape, not a prompt. Minimal fixes,
   in order: a Linux equivalent (bubblewrap or Landlock around the same spawn point), and an
   Orca-side capability check, so the runner gets a **per-session scoped token** (only the
   agents/orca verbs, only this bot) instead of reading the owner token, which would also bound
   what a compromised runner can do.
2. ~~Restricted terminal workers~~ **Done** (see _Terminal workers_ below).
3. The **keychain**: gh's and Claude's items are reachable through `security` by any same-user
   process whose ACL allows it. The sandbox profile does not deny the keychain, because Claude
   reads its own sign-in there.
4. The loopback **hook server** port and any `websocket` runtime transport stay reachable from the
   agent; both refuse without a token the agent no longer has.

## Build notes

- Corepack's `pnpm@12.18.0` shim failed with `bin/pnpm.cjs` missing; the
  workaround is to call `~/.cache/node/corepack/v1/pnpm/12.18.0/pnpm` directly.
- `/Applications/Xcode.app` only ships the macOS 12.3 SDK. The native
  `provider-exec` helper needs `proc_signal_with_audittoken`, so the build used
  `DEVELOPER_DIR=/Library/Developer/CommandLineTools` (SDK 26.5).
- `pnpm build:cli` symlinks `/usr/local/bin/orca-dev` to this worktree's
  launcher.
