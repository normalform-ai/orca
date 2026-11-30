# Native clauz3 approval panel (phase 1)

Restricted Claude sessions (`agentSessionModes.claude = 'clauz3-restricted'`, from the spike in
`docs/clauz3-restricted-worker/`) are now approved inside Orca, beside the agent pane that asked,
instead of in clauz3's web page.

## How it fits together

| Piece       | Where                                                            | Role                                                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key handoff | `src/main/clauz3/clauz3-launch-handoff.ts`, `clauz3-key-pipe.ts` | Main makes a private FIFO (0600 in a 0700 temp dir), opens its read end, and launches `clauz3 start claude --no-browser --approver-key-fd 3 … 3>'<fifo>'` (normalform-ai/clauz3#62). clauz3 picks its port, writes `{origin, key, login_url}` to fd 3 once ready, and closes it before the agent starts. Main reads the line, removes the FIFO and only then registers the session. |
| Broker      | `src/main/clauz3/clauz3-approval-broker.ts`                      | Holds every session's token, polls `GET /api/requests`, mints a one-time card id per displayed request, keeps a frozen `shown` snapshot, and turns `{cardId, decision}` into `POST /api/requests/{id}/decision` with `Authorization: Bearer` and `shown` (incl. `program_sha256`). Maps 404 → gone, 409 → decided / changed, 400 → refused.                                         |
| Window IPC  | `src/main/clauz3/clauz3-approval-window.ts`                      | `clauz3Approvals:list/decide`, accepted only from the main window's top-level frame. No runtime RPC, CLI verb, automation, plugin frame or paired client reaches it. OS notification (summary only) when Orca is not focused.                                                                                                                                                       |
| View model  | `src/shared/clauz3/clauz3-approval-view.ts`                      | Record → card view, field for field with clauz3's `_render_card` / `render_guarantees` (coverage labels and severity, simulated tools, profile problems). Approve is withheld when the program does not hash to `program_sha256` or a field could not be read.                                                                                                                      |
| Renderer    | `src/renderer/src/components/clauz3/`                            | Card, pane dock (portal into the agent's pane, collapsible "Waiting for approval (n)" strip), sidebar badge.                                                                                                                                                                                                                                                                        |

Upstream seams (one or two lines each): `TerminalPaneSurface.tsx`, `card-identity-parts.tsx`,
`attach-main-window-services.ts`, `preload/index.ts`, `preload/api-types.ts`, the two spawn choke
points (now `await`).

## Who can decide

- The renderer never sees a token, an origin or a request id it could aim elsewhere; it names a
  card id that main minted and spends on first use.
- Decide IPC is refused unless it comes from the Orca window's main frame.
- Card buttons and keys ignore untrusted (script-dispatched) DOM events; approve is inert for
  750 ms after a card appears or changes.
- Nothing in the orca CLI, runtime RPC, automations or agent verbs calls the broker.

## Keyboard

Focused card: `⌘↩` / `Ctrl+Enter` approve once, `⌘⇧↩` opens Always allow (then `⌘↩` confirms,
`Esc` cancels), `⌘⌫` / `Ctrl+Backspace` reject. Buttons are ordinary tab stops. A notification
click or the sidebar badge reveals and focuses the card.

## Key handoff

The approver key goes from clauz3 straight to Orca's main process over a pipe main owns. It is
never in an environment variable, argv, the pty, scrollback, or a file (clauz3 writes no link file
when the key is handed off). The launch line carries only the FIFO's path. A one-line pipe write is
atomic and reaches exactly one reader: when main reads the line, no other process has the key; if
it never arrives (an old clauz3 without `--approver-key-fd`, or a failed start), Orca never
registers the session, so nothing in Orca can approve for it. This needs clauz3 main (`8468da1` or
later, which has #62), e.g. `uv tool install git+https://github.com/normalform-ai/clauz3`, or a venv
built from main pinned with the `clauz3Command` setting (from orca#2) when the global install is
older.

Remaining boundary, from clauz3 #62's own threat model: clauz3's service child still receives the
decision and signing keys through its environment, which same-user processes can read. That is
clauz3's follow-up, not part of the Orca hand-off.

## Not yet

1. **`shown` re-check.** clauz3's HTTP decision endpoint does not yet re-check `shown` (clauz3 C1).
   Main sends it anyway and re-reads the record before posting, refusing a stale card itself; a
   change between that read and the POST is only caught once C1 lands.
2. **Polling.** clauz3 has no push yet: main polls fast while requests change, backs off while
   idle, and stops when no session is left.
3. The Approvals page, coordinator feed, native-chat sessions, remote hosts, mobile.

## Screenshots

**Combined worker demo** (isolated dev build, everything from main: clauz3 `8468da1` in a venv
built from main and pinned with `clauz3Command`; agents/orca and agents/core installed with
`clauz3 install gh:normalform-ai/clauz3-tools-agents`; `agentDefaultSurface` set to `chat`).
`orca orchestration worker-start --agent claude` fell back from chat to a restricted terminal
worker (orca#2). The agent first bundled write, commit and `worker_done` into one program; that
card was rejected in the panel with a note asking for two programs. The write-and-commit card was
approved with `⌘↩` (key via `--approver-key-fd`, never printed: the worker's scrollback has no
`login?key=`), the `worker_done`-only program was auto-approved by agents/orca's
`worker-approval-policy.json`, and the coordinator received one `worker_done` with outcome
`succeeded` (task `completed`) about 4 min after `worker-start`.

![worker demo](worker-demo.gif)
![worker waiting](13-main-waiting.png)
![worker done](14-main-done.png)

Earlier run (clauz3 PR branches merged in a scratch venv, one click, 72 s):

![worker waiting](11-agents-orca-waiting.png)
![worker done](12-agents-orca-done.png)

Single-session runs:

Dev build (isolated profile), a real restricted Claude session in a scratch repo, with the key
handed over the pipe by clauz3 #62:

![waiting, fd handoff](05-fd-handoff-waiting.png)
![approved, fd handoff](06-fd-handoff-approved.png)

Earlier run (interim env route, same panel):

![waiting](01-waiting-for-approval.png)
![after approve](04-after-approve.png)

Component fixtures (`pnpm fixtures:shot clauz3/Clauz3ApprovalCard --theme both`):

![pending](fixture-pending-dark.png) ![gaps](fixture-gaps-light.png) ![blocked](fixture-cannot-approve-light.png)
