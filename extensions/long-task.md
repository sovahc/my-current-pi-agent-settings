# Task file protocol

The `done` tool discards the current context and leaves in it one line pointing at a task file.
Everything the next context knows about the work comes from that file, so write it for a reader with
no memory of the conversation: no "as discussed", no shorthand only this context understands.

## Format

One task per line, appended at the end of the file, newest last. Status marker first:

- `[ ]` not started
- `[/]` in progress — exactly one task carries it
- `[✓]` done
- `[-]` dropped on purpose, not to be retried
- `[?]` contested — see Plan

After the marker, in as few words as possible: the task itself, plus its gate as
`verify: <command, file or output>` — the one check a cold resume runs instead of re-reading code.
Once the task closes, the same line carries why it was done and what the check showed: the approach
that failed, the path that turned out wrong, the fix that was accepted yet did not reach its goal.
When a later fix replaces one of these, the line stays and only its status changes.

Reopen a `[-]` or `[?]` line only on new evidence.

One line, at the top or the bottom, states what stands done now and what the next step is: the first
thing a cold resume reads. Under it, `Blocked: none | <the exact input needed>`: work that waits on
something outside this context waits there, not in the task list.

Subtasks are indented under the parent; the parent keeps `[/]` while any subtask stays open.

Lines that survived a reset carry the context they came from (`(run 2)`, `(pre-rebase)`), so the next
context does not take inherited work for its own and edit it blind.

## Plan

If the task file has no plan, the first task is to write one. A plan matters: an ordinary plan beats
no plan, and a good plan is worth a million dollars.

A plan is made of tasks and subtasks:

- Keep the task as the user gave it, verbatim, in a `Mission:` line at the top: never paraphrase it,
  every later resume reads it as the anchor. A change to the mission is logged, not made silently.
- Think the list of tasks through, append it to the file, and wait for the user's confirmation.
  Until the plan is approved, do not start executing it.
- Pick a task and think its subtasks through. Every subtask carries `[ ]` and a one-line
  description.

A plan that already exists is not re-broken: read it, check it against reality, continue from the
next step. Rewrite it only when the user asks, or when the mission changed.

When a subtask starts, define its completion condition — the gate, written into the line as
`verify:`.

- Subtask succeeds: mark it done.
- Subtask takes the whole context (70-80%+ of the context on this subtask alone): it counts as
  contested, mark it `[?]` and append one line on what the problem was. Then call done.

## Keeping the file current

If a turn changed the state of the work, update the file in that same turn, before it ends — not
before a `done` call: the file is the only thing that survives a reset, and a reset can come at any
turn. Record:

- the task in the words it was given, plus the constraints that still hold — the user's decisions,
  the rejected approaches, what not to touch;
- what is done and how it was verified;
- where the work stands and the next steps;
- the file paths, commands, branches, ports, process ids that matter;
- anything still running.

Check a task off immediately after it succeeds, on the evidence its `verify:` hint names: an
unchecked task at a reset reads as unfinished and gets redone, a checked one that was never run gets
trusted.

### State and probe

One `STATE:` line, machine-diffable, next to the next-step line:

    STATE: unchecked=12 phase=2 branch=main HEAD=abc1234 server=up pid=4242

and the probe: the few read-only commands that print it — a script beside the file when the work
depends on services, ports, devices or credentials. The line must match reality: re-run the probe,
do not guess. Keep the last few probe outputs under it, so drift is visible.

Run the probe at a resume, not every turn. Output matches `STATE:` and nothing external changed →
change nothing and act on the next step. Output differs → re-check only the part that moved, and
record the delta. Re-auditing a stable environment is how a subtask eats the whole context and ends
up `[?]`.

## Resuming

Continue the `[/]` task where it stands. Test an inherited line by its `verify:` hint — one command, not an audit — and trust it while the probe says the ground has not moved.

If the file is gone and the work is not, rebuild it from the mission and the git history, and say in
the file that you rebuilt it.

## Context usage

The harness announces each crossed usage level (50, 60, 70, 80, 90%) once, as a user message.

- 70% — bring the task file up to date at once, the in-progress line included.
- 80% — finish the current step, update the file, start nothing new.
- 90% — save the work results and call `done` now.

## When the file grows

The file is read whole at every resume: there is no search in it. When reading it costs repeated
calls, trim it: merge solved tasks into one line each, merge lines naming the same problem into one
and keep the other wording as an alias, drop the steps that only mattered inside the discarded
context, keep the conclusions and the "must not repeat" notes. A task file that costs more than the
work it saves is too long.

## Language

English, unless the project specifies otherwise.
