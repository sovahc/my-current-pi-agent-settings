/**
 * tool_replace — model-driven context cleanup with visible plaques.
 *
 * The model names the result it wants gone by quoting text from it: `match` is one or more
 * substrings, and the target is the single tool result on the branch that contains all of them.
 * Zero or several matches are refused, with the candidates listed so another quote can be added.
 * The replacement is persisted as pi's native `context_edit` entry, so pi's own session projection
 * applies it to every later LLM call and it survives reload and fork. A tool-renderer wrapper
 * draws the replaced row as a one-line plaque, because the raw session entry keeps its content.
 *
 * Scope: toolResult replacement by content match, one replacement per result, display plaque for
 * any replaced result whose tool has a result renderer, fork-safe persistence. No pi patch.
 */

import { Type } from "@mariozechner/pi-ai";
import { type ExtensionAPI, type ExtensionContext } from "@mariozechner/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

// Replacements persisted by older versions of this extension, migrated to context_edit on load.
const LEGACY_TYPE = "context-replacement";
const TOOL_NAME = "replace_tool_output";
const CANDIDATE_LIMIT = 8;
const SNIPPET_CHARS = 90;

const err = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

/** pi's SessionManager narrowed to the one write method this extension needs. */
type ContextEditWriter = {
  appendContextEdit(targetId: string, replacement: { content: string } | null): string;
};

interface ToolResultRow {
  entryId: string;
  toolCallId: string;
  toolName: string;
  time: string;
  text: string;
  replaced: boolean;
}

/**
 * Tool results on the current branch, oldest first — the match space. `replaced` comes from the
 * context_edit entries already on the branch: a result that is already replaced contributes its
 * raw text to the session but its replacement to the model, so re-replacing it is pointless.
 */
function branchToolResults(ctx: ExtensionToolContext) {
  const branch = ctx.sessionManager.getBranch();
  const edited = new Set<string>();
  for (const entry of branch) {
    if (entry.type === "context_edit") edited.add(entry.targetId);
  }
  const rows: ToolResultRow[] = [];
  for (const entry of branch) {
    if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
    const message = entry.message;
    rows.push({
      entryId: entry.id,
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      time: entry.timestamp.slice(11, 19),
      text: message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n"),
      replaced: edited.has(entry.id),
    });
  }
  return rows;
}

const quoted = (quotes: string[]) => quotes.map((quote) => JSON.stringify(quote)).join(" + ");

const clip = (line: string) => (line.length > SNIPPET_CHARS ? `${line.slice(0, SNIPPET_CHARS)}…` : line);

/** Head line, plus the line holding the first quote when it differs: what tells two results apart. */
function snippet(text: string, quote: string) {
  const lineAt = (index: number) => {
    const start = text.lastIndexOf("\n", index) + 1;
    const end = text.indexOf("\n", index);
    return text.slice(start, end === -1 ? text.length : end).trim();
  };
  const head = lineAt(0);
  const at = text.indexOf(quote);
  if (at === -1 || lineAt(at) === head) return clip(head);
  return clip(`${head} ⋮ ${lineAt(at)}`);
}

const rowLabel = (row: ToolResultRow) => `${row.toolName} @ ${row.time} (${row.text.length} chars)`;

export default function (pi: ExtensionAPI) {
  // toolCallId -> replacement text, for the plaque renderer (rebuilt from the branch on load).
  const replacements = new Map<string, string>();
  // toolCallId -> invalidate(), populated as any tool row renders, so a staged replacement
  // can force exactly that row to redraw as a plaque.
  const invalidators = new Map<string, () => void>();

  // Plaque renderer for every tool. Resolvers run before the tool's own renderers, for any tool
  // name — built-in, extension-registered, or absent from this session's registry — so one
  // wrapper covers them all without needing cwd or a per-tool definition.
  pi.registerToolRenderer((_toolName, next) => {
    const base = next();
    const renderResult = base?.renderResult;
    // A tool with no renderResult is left alone: pi draws those rows with its own raw-text
    // fallback, and a renderResult returning nothing blanks the row rather than falling back.
    if (!renderResult) return base;
    return {
      ...base,
      renderResult(result, options, theme, context) {
        invalidators.set(context.toolCallId, context.invalidate);
        const replacement = replacements.get(context.toolCallId);
        if (replacement === undefined) return renderResult(result, options, theme, context);
        return new Text(theme.fg("dim", `↻ ${replacement}`), 0, 0);
      },
    };
  });

  // Rebuild the plaque cache from the branch, and move legacy custom entries onto context_edit.
  // Runs on load and on tree navigation: the projection follows the new branch on its own, but the
  // drawn plaques have to be re-read from it.
  const syncFromBranch = (ctx: ExtensionContext) => {
    replacements.clear();
    const branch = ctx.sessionManager.getBranch();
    const entryIdByToolCall = new Map<string, string>();
    const toolCallIdByEntry = new Map<string, string>();
    for (const entry of branch) {
      if (entry.type === "message" && entry.message.role === "toolResult") {
        entryIdByToolCall.set(entry.message.toolCallId, entry.id);
        toolCallIdByEntry.set(entry.id, entry.message.toolCallId);
      }
    }
    const edited = new Set<string>();
    for (const entry of branch) {
      if (entry.type !== "context_edit") continue;
      const toolCallId = toolCallIdByEntry.get(entry.targetId);
      if (!toolCallId || edited.has(entry.targetId)) continue;
      edited.add(entry.targetId);
      const content = entry.replacement?.content;
      const text = typeof content === "string"
        ? content
        : (content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n");
      replacements.set(toolCallId, text);
    }
    const writer = ctx.sessionManager as unknown as ContextEditWriter;
    for (const entry of branch) {
      if (entry.type !== "custom" || entry.customType !== LEGACY_TYPE) continue;
      const data = entry.data as { toolCallId: string; text: string } | undefined;
      const targetId = data ? entryIdByToolCall.get(data.toolCallId) : undefined;
      if (!data || !targetId || edited.has(targetId)) continue;
      try {
        writer.appendContextEdit(targetId, { content: data.text });
        edited.add(targetId);
        replacements.set(data.toolCallId, data.text);
      } catch {
        // Off-branch or already gone: the legacy entry stays, the replacement does not apply.
      }
    }
    for (const invalidate of invalidators.values()) invalidate();
  };

  pi.on("session_start", (_event, ctx) => syncFromBranch(ctx));
  pi.on("session_tree", (_event, ctx) => syncFromBranch(ctx));

  // Tool: model replaces a toolResult with arbitrary text, by quoting its content.
  pi.registerTool({
    name: TOOL_NAME,
    label: "Replace Tool Output",
    description:
      "Drop a tool result you no longer need: its content is replaced by replacementText in all later context. " +
      "Name the target with match: one or more substrings copied verbatim from that result. The target is the " +
      "single tool result that contains all of them; if none or several contain them the call fails and says " +
      "which results matched, so you add another substring until exactly one does. " +
      "Call it as soon as a result stops mattering: a read of a file that turned out irrelevant — replace it in " +
      "the turn right after reading it, before anything else; a call that failed (a rejected edit, an errored " +
      "command) — once the retry succeeds, replace the failed call with a short text saying what went wrong and " +
      "that it is already fixed. A result can be replaced only once. " +
      "Keep replacementText to one short line: what the result was and why it is gone. " +
      "Never replace a result you still need.",
    parameters: Type.Object({
      match: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        description:
          "Substrings copied verbatim from the result to drop; the target is the only tool result containing all of them. " +
          "One usually suffices — use a distinctive line, not a header every result starts with. Add more substrings when one is ambiguous.",
      }),
      replacementText: Type.String({
        description: "One short line stating what the result was and why it is gone; it fully replaces the original output in context.",
      }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const quotes = params.match;
      const rows = branchToolResults(ctx);
      const searchable = rows.filter((row) => row.toolName !== TOOL_NAME && !row.replaced);
      const hits = searchable.filter((row) => quotes.every((quote) => row.text.includes(quote)));
      if (hits.length === 0) {
        const stale = rows.filter((row) => row.replaced && quotes.every((quote) => row.text.includes(quote)));
        if (stale.length > 0) {
          const note = replacements.get(stale[0].toolCallId) ?? "(no replacement text)";
          return err(`${rowLabel(stale[0])} is already replaced with ${JSON.stringify(note)} — nothing to do.`);
        }
        const shown = searchable.slice(-CANDIDATE_LIMIT);
        const index = shown.map((row) => `  ${rowLabel(row)}: ${snippet(row.text, quotes[0])}`).join("\n");
        return err(
          `No tool result on this branch contains ${quoted(quotes)}. Searched ${searchable.length} result(s)` +
          `${shown.length < searchable.length ? `, showing the last ${shown.length}` : ""}:\n${index}\n` +
          `Quote a shorter substring copied from the result you want to drop.`,
        );
      }
      if (hits.length > 1) {
        const listed = hits.slice(0, CANDIDATE_LIMIT)
          .map((row, i) => `  ${i + 1}) ${rowLabel(row)}: ${snippet(row.text, quotes[0])}`)
          .join("\n");
        return err(
          `${quoted(quotes)} matches ${hits.length} tool results${hits.length > CANDIDATE_LIMIT ? ` (first ${CANDIDATE_LIMIT} shown)` : ""}:\n${listed}\n` +
          `Nothing was replaced. Add another substring that appears only in the one you mean.`,
        );
      }
      const target = hits[0];
      try {
        (ctx.sessionManager as unknown as ContextEditWriter).appendContextEdit(target.entryId, {
          content: params.replacementText,
        });
      } catch (error) {
        return err(`Could not append the context edit: ${error instanceof Error ? error.message : String(error)}`);
      }
      replacements.set(target.toolCallId, params.replacementText);
      invalidators.get(target.toolCallId)?.(); // force that row to redraw as a plaque
      return {
        content: [{ type: "text", text: `Replaced ${rowLabel(target)} with one line.` }],
      };
    },
  });

  // Hint: when read output is truncated, tell the model to drop it by quoting it right away.
  pi.on("tool_result", (event) => {
    if (event.toolName !== "read") return;
    if (!event.details?.truncation?.truncated) return;
    const hint =
      `\n\n[Context tip: this read is truncated. If it is irrelevant, drop it now with ` +
      `replace_tool_output(match=["a distinctive line from this output"], replacementText="one line") — ` +
      `the target is the only tool result containing the quote; add quotes if one is not enough.]`;
    return { content: [...event.content, { type: "text" as const, text: hint }] };
  });
}
