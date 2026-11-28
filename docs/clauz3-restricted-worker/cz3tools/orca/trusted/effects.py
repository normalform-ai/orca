"""Trusted Orca orchestration effect: one ``orca orchestration send`` per call.

The body passes an explicit argument vector (never a shell string). The prover
records each call as a fact; the body runs only under ``clauz3 run``.
"""

import subprocess

import deal

import clauz3


@clauz3.requires(
    lambda sender, msg_type, subject, body, task_id, dispatch_id, outcome: msg_type
    in ["worker_done", "question", "escalation", "status"],
    message="msg_type must be worker_done, question, escalation or status",
)
@clauz3.requires(
    lambda sender, msg_type, subject, body, task_id, dispatch_id, outcome: outcome
    in ["succeeded", "failed", ""],
    message="outcome must be succeeded, failed or empty",
)
@clauz3.requires(
    lambda sender, msg_type, subject, body, task_id, dispatch_id, outcome: len(sender) > 0
    and len(subject) > 0
    and not sender.startswith("-")
    and not task_id.startswith("-")
    and not dispatch_id.startswith("-"),
    message="sender and subject must be non-empty; ids must not start with '-'",
)
@deal.has("io", "syscall")
@clauz3.trusted
def send(
    sender: str,
    msg_type: str,
    subject: str,
    body: str,
    task_id: str,
    dispatch_id: str,
    outcome: str,
) -> str:
    """Send one orchestration message from ``sender`` (an Orca session id)."""
    argv = [
        "orca", "orchestration", "send", "--from", sender, "--type", msg_type,
        "--subject", subject, "--body", body,
    ]
    if task_id:
        argv += ["--task-id", task_id]
    if dispatch_id:
        argv += ["--dispatch-id", dispatch_id]
    if outcome:
        argv += ["--outcome", outcome]
    completed = subprocess.run(  # noqa: S603
        argv, capture_output=True, text=True, timeout=60, check=True
    )
    return completed.stdout
