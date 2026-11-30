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

## Build notes

- Corepack's `pnpm@12.18.0` shim failed with `bin/pnpm.cjs` missing; the
  workaround is to call `~/.cache/node/corepack/v1/pnpm/12.18.0/pnpm` directly.
- `/Applications/Xcode.app` only ships the macOS 12.3 SDK. The native
  `provider-exec` helper needs `proc_signal_with_audittoken`, so the build used
  `DEVELOPER_DIR=/Library/Developer/CommandLineTools` (SDK 26.5).
- `pnpm build:cli` symlinks `/usr/local/bin/orca-dev` to this worktree's
  launcher.
