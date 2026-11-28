# Spike: an Orca worker as a restricted clauz3 session

Phase 0 spike, 2026-11-28. Branch `cmungall/clauz3-restricted-worker` on
normalform-ai/orca, based on upstream `stablyai/orca` main `0ac67a2e8a`.

**Result: it works.** An `orca orchestration worker-start --agent claude` worker
started as `clauz3 start claude`, with Claude's native tools off. It wrote a file
and committed it through one proved program. It then sent `worker_done` through a
second proved program. A person approved both in clauz3's web approval page. The
coordinator saw `state=succeeded stage=settled`. The whole run took 2 min 40 s,
including two approvals by hand.

## How it was tested

- Dev build only. `pnpm dev:fresh` ran with `ORCA_FRESH_PROFILE_DIR` set to a
  scratch profile, plus `DEVELOPER_DIR=/Library/Developer/CommandLineTools`
  (see the build notes below). The installed Orca app and its settings were not
  touched.
- The setting was turned on in the dev profile only, through the dev renderer
  (CDP): `window.api.settings.set({agentSessionModes: {claude: 'clauz3-restricted'}})`.
  There is no settings UI for it yet.
- The scratch repo `toy-repo` had `stdlib:filesystem`, `stdlib:git` and the
  spike `cz3tools/orca` library ([`cz3tools/orca`](cz3tools/orca)) installed and
  committed under `.clauz3/`.
- The coordinator was a plain shell terminal in the dev app
  (`orca-dev terminal create`). Orchestration was driven from the dev CLI with
  `--from <that terminal>` and the hosting Orca's `ORCA_*` variables unset:

  ```sh
  orca-dev orchestration worker-start --from term_<coordinator> \
    --spec "Toy task: create hello.txt … commit … report worker_done." \
    --agent claude --repo path:<toy-repo> --worktree new-top-level --name cz3-toy-1
  ```

- Approvals were made in Chrome on clauz3's `/ui` page.
- Unit tests: `vitest run src/shared/agent-launch/restricted/` (19 pass).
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
   - Output: `clauz3 start claude --prompt '<preamble+task>'`.
   - It runs after plugins, so a plugin cannot undo it.
5. `clauz3 start claude` checks the MCP bridge and starts the approval service on
   a random localhost port. It opens the approval page in the default browser,
   then runs `claude --strict-mcp-config --setting-sources "" --settings {disableAllHooks…}
   --restricted --tools "" --permission-mode dontAsk --allowedTools mcp__clauz3__* --append-system-prompt … -- <prompt>`.

### What the patch is

| File                                                             | Change                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/agent-launch/restricted/clauz3-restricted-launch.ts` | A pure translator from `claude …` to `clauz3 start claude …`. It keeps env-assignment prefixes, `--model`, and the prompt (`-- text` or `--prefill text`). It drops every other Claude flag and reports what it dropped. It refuses resume (`--resume`/`-c`), compound lines, non-claude commands and Windows shells. |
| `src/main/ipc/pty/spawn/spawn-restricted-session-mode.ts`        | Applies the setting and **fails closed**: an unsupported agent or an unwrappable line throws instead of launching natively.                                                                                                                                                                                           |
| `spawn.ts`, `spawn-run.ts`                                       | One line each, after `applyAgentLaunchPluginHook`.                                                                                                                                                                                                                                                                    |
| `global-settings-base.ts`                                        | Composes `AgentSessionModeSettings`: optional `agentSessionModes?: Partial<Record<TuiAgent, 'native' \| 'clauz3-restricted'>>`. If absent, every agent stays native, so the default is off.                                                                                                                           |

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
- **The orca CLI from inside a program.** The trusted `send` effect runs
  `orca orchestration send …`. The effect body inherits the pty's environment,
  so `orca` on PATH reached the dev runtime and the caller identity resolved.
  With no prompting, the agent found the library through `mcp__clauz3__tools`
  and stated `only_types(["worker_done"])`, `only_dispatch("ctx_…")` and
  `sends_at_most(1)`.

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

   This must be fixed before anything beyond a spike.

2. **The worker protocol needs a trusted library.** With no Bash, the worker
   cannot run `orca orchestration send/ask/check/reply`. The spike library
   `cz3tools/orca` (`send` plus `only_types`, `only_dispatch`, `sends_at_most`)
   covers `worker_done`, `question`, `escalation` and `status`. It still needs:
   - `ask`, which blocks for an answer, so it needs a long effect timeout;
   - `check` and `inbox --peek` for read-only mail;
   - `task-update`.

   **Every report needs a human approval** unless an approval policy
   auto-approves `only_types(["worker_done","status"]) ∧ only_dispatch(<own>)`.
   That policy is the obvious next step, and it should become `stdlib:orca`.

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
   into one program, so the toy needed two approvals in total.
10. **Trusted code lives in the worktree.** The `.clauz3/cz3tools` layer sits in
    the agent's worktree. A filesystem program the person approves could
    rewrite it. clauz3 fingerprints the selection at start, so changes only
    take effect after a restart, but approvers should refuse writes under
    `.clauz3/`.

## Minimal hook set Orca would need upstream

So that clauz3 can be a plugin rather than a fork patch:

1. **A per-agent or per-repo launch wrapper as a first-class setting.** It must
   apply to every launch, **including restores and resumes**, and must **fail
   closed**. `agent.launch.before` today fails open, has a 2 s deadline, skips
   restores and resumes, and can be undone by another plugin. The spike's
   `agentSessionModes` is this setting in its smallest form. Upstream would
   generalise it to `agentLaunchWrappers: {claude: {command: 'clauz3 start claude', promptFlag: '--prompt', resume: 'clauz3 resume {wrapperSessionId}'}}`.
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
5. _(Already enough.)_ Running `orca orchestration send` from a trusted effect
   works, because the effect inherits the terminal's `ORCA_*` environment.

## Build notes

- Corepack's `pnpm@12.18.0` shim failed with `bin/pnpm.cjs` missing; the
  workaround is to call `~/.cache/node/corepack/v1/pnpm/12.18.0/pnpm` directly.
- `/Applications/Xcode.app` only ships the macOS 12.3 SDK. The native
  `provider-exec` helper needs `proc_signal_with_audittoken`, so the build used
  `DEVELOPER_DIR=/Library/Developer/CommandLineTools` (SDK 26.5).
- `pnpm build:cli` symlinks `/usr/local/bin/orca-dev` to this worktree's
  launcher.
