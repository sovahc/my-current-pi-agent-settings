# Task file protocol

The `done` tool discards the current context and leaves in it one line pointing at a task file.
Everything the next context knows about the work comes from that file.

## Format

One task per line, appended at the end of the file, newest last. Status marker first:

- `[ ]` not started
- `[/]` in progress — exactly one task
- `[✓]` done
- `[-]` dropped on purpose, not to be retried
- `[?]` left open because the context ran out — see Algorithm

After the marker, the task itself in as few words as possible. When a task closes, a summary goes
under its line: which approach failed, which path turned out wrong, which fix was accepted yet gave
no result. When a later fix replaces one of these summaries, the line stays — only its status
changes.

## Rules

- Create a task file only on the user's direct request, following the Algorithm section.
- Starting from a clean context, continue the `[/]` task where it stands.
- Return to a `[-]` line only on new data that changes the decision to drop it.
- Return to a `[?]` line once no open tasks are left. Close a hopeless `[?]` as `[-]`.
- The task file lives at ~/Projects/<project-name>/task.md unless told otherwise.
- File content is in English unless the project specifies otherwise.

## Algorithm

1. Keep the task in the user's own words, verbatim, in a first `Mission:` line (fixing grammar and
   syntax is allowed).
2. Think the list of tasks through and append it to the file. Each task carries `[ ]` and a one-line
   description.
3. Ask the user what to adjust until they fully agree with the plan; then start executing the plan.
4. Starting a task — mark it `[/]`.
5. Task done — `[/]` -> `[✓]` and write the summary as a paragraph under its line.
6. The harness warns that the context is 80% full or more (it announces each crossed context usage
   level — 50, 60, 70, 80, 90% — once, as a user message) — immediately write the task state as a
   paragraph under its line, mark it `[?]`, then call `done`.
