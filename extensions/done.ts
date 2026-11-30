/**
 * Done tool - discard this context and continue the work from a task file.
 *
 * The task file stands in for both the memory file and a handover text: the model keeps it current
 * while it works, and the reset carries over a single line pointing at it. Nothing is inlined, so
 * the handover costs one line of context whatever the length of the record.
 *
 * The pointer reaches the model as a compaction summary, inside the fixed frame pi adds around one
 * (`COMPACTION_SUMMARY_PREFIX`). Qwen takes that frame for a summarized session and wanders off
 * instead of opening the file: without compaction-summary-unwrap.ts next to this file, which strips
 * the frame on the way out, the reset fails. The other models are not tested.
 *
 * The file is checked when the tool is called, not at the turn boundary: a reset pointing at a
 * missing file has already discarded the only conversation that knew where the work stood.
 *
 * Context-usage marks ride on the same boundary: the model does not see the footer percentage, so each
 * crossed level (50, 60, 70, 80, 90%) is announced once as a user-role message. The last three tell it
 * to wrap up, the last one to save and call `done`.
 *
 * The task file protocol sits in long-task.md next to this file: the declaration only points at it, so the
 * rules cost a read call instead of sitting in every request. Discovery reads *.ts and *.js here, so the
 * Markdown file is never loaded as an extension.
 */

import {
	defineTool,
	type ExtensionAPI,
	type SessionBoundaryDraft,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Protocol text of the tool: long, read on demand, out of the declaration and of the system prompt. */
const PROTOCOL_DOC = join(homedir(), ".pi", "agent", "extensions", "long-task.md");

/** Task file of the reset armed by a `done` call, cleared by the turn boundary that carries it out. */
let armed: string | null = null;

/** Context-usage marks, announced once each when the usage crosses the level. */
const LEVELS: ReadonlyArray<{ percent: number; text: string }> = [
	{ percent: 50, text: "[Harness info: Context usage crossed 50%]" },
	{ percent: 60, text: "[Harness info: Context usage crossed 60%]" },
	{ percent: 70, text: "[Harness warning: Context usage crossed 70%. Bring the task file up to date now, then finish the current step]" },
	{ percent: 80, text: "[Harness warning: Context usage crossed 80%. Finish the current step and update the task file; start nothing new]" },
	{ percent: 90, text: "[Harness warning: Context usage crossed 90%. Save the work results to the task file and call done now]" },
];

/** Highest level announced in the current context, -1 below the first one; follows the usage back down after a reset. */
let announced = -1;

/** Index of the highest level the usage has crossed, -1 below the first one. */
function levelAt(percent: number): number {
	let level = -1;
	for (let i = 0; i < LEVELS.length && percent >= LEVELS[i].percent; i++) {
		level = i;
	}
	return level;
}

/** The one line a cold resume gets: everything else has to come from the file itself. */
function handover(file: string): string {
	return `Read your task - ${file}`;
}

function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

const doneTool = defineTool({
	name: "done",
	label: "Done",
	description:
		"Resets this context, leaving in it only a pointer to the task.md file with the instruction to read it. "+
		"The task file protocol - its format, statuses, what to record and when - lives in " + PROTOCOL_DOC + ": "+
		"read that file before creating or editing a task file, and read it again after a reset, which leaves nothing but the pointer.",
	promptSnippet: "Discard this context and continue the work from a task.md file",
	promptGuidelines: [
		"Call done alone, or last in a tool batch, and never twice in a row: after it you are already continuing from the task file.",
	],
	parameters: Type.Object({
		task_md: Type.String({
			description: "Path to the task file to continue from. The file has to exist.",
		}),
	}),

	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		const file = resolve(ctx?.cwd ?? process.cwd(), params.task_md.trim());
		if (!isFile(file)) {
			return {
				content: [
					{
						type: "text",
						text: `Task file ${file} does not exist, so nothing was reset: this conversation is still intact. Write the file, then call done again with its path.`,
					},
				],
				details: { carried_out: false, task_file: file },
			};
		}
		armed = file;
		return {
			content: [{ type: "text", text: handover(file) }],
			details: { carried_out: true, task_file: file },
		};
	},
});

export default function (pi: ExtensionAPI) {
	pi.registerTool(doneTool);

	pi.on("turn_end", (event, ctx) => {
		if (armed === null) {
			return;
		}
		const file = armed;
		armed = null;
		announced = -1;
		if (ctx.hasUI) {
			ctx.ui.notify("Done: context discarded at end of turn", "info");
		}
		const entries: SessionBoundaryDraft[] = [{ type: "compaction", summary: handover(file), firstKeptEntryId: null }];
		// Without runnable context the compaction is still committed, so the handover survives to
		// whatever the next request is, but Pi would reject a continuation.
		if (event.outcome !== "completed" || !event.context.canContinue) {
			return { entries };
		}
		return { entries, continue: true };
	});

	pi.on("turn_end", (event, ctx) => {
		// A compaction draft in the proposal discards this context: there is nothing to announce into it.
		if (event.entries.some((entry) => entry.type === "compaction")) {
			return;
		}
		const percent = ctx.getContextUsage()?.percent;
		if (percent === null || percent === undefined) {
			return;
		}
		const level = levelAt(percent);
		const crossed = level > announced;
		announced = level;
		if (!crossed) {
			return;
		}
		const entries: SessionBoundaryDraft[] = [
			...event.entries,
			{ type: "custom_message", customType: "context-usage", content: LEVELS[level].text, display: true },
		];
		// The last mark is an order: with no pending tool results it gets a request of its own.
		const order = level === LEVELS.length - 1 && event.toolResults.length === 0 && event.outcome === "completed" && event.context.canContinue;
		return order ? { entries, continue: true } : { entries };
	});
}
