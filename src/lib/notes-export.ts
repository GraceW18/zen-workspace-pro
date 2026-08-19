// =============================================================================
// Notes export — pure converters + a file-download helper.
//
// Three things live here so they're trivially testable in isolation:
//
//   1. toMarkdown(note)   — canonical serialization. Every other
//                           format is derived from this so the file
//                           output and the "push to Anytype" push
//                           never disagree about what a note *is*.
//
//   2. toHtml(note)       — a tiny standalone HTML document for the
//                           .html download. Self-contained (inline
//                           styles, no external assets) so it opens
//                           cleanly in any browser, on any machine,
//                           without depending on the webapp's bundle.
//
//   3. toTxt(note)        — title + body separated by a divider
//                           line. Strips markdown syntax enough that
//                           the .txt reads as prose rather than
//                           `# heading **bold**`. Not perfect — for
//                           full md→text fidelity you'd run a
//                           renderer — but good enough for a
//                           "drop into Slack / paste into Notion"
//                           use case.
//
//   4. toCsv(notes[])     — flat spreadsheet of multiple notes.
//                           Columns: title, body, updatedAt,
//                           syncedTo. Quoted & escaped per RFC 4180
//                           so newlines and commas in the body
//                           don't break the import.
//
// `downloadNote()` is the only side-effectful export in this file:
// it builds a Blob, hands the browser an <a download> click, and
// revokes the object URL after the click. Everything else above
// is pure and works under SSR / without a window.
//
// The `Push to Anytype` flow does NOT use any of these helpers —
// the extension bridge sends the raw markdown body directly to
// Anytype's local API, which has its own markdown renderer. But
// the title format is shared (the "Untitled note" fallback) so a
// downloaded .md file and a pushed Anytype page look the same
// when viewed side by side.
// =============================================================================

import type { Note } from "./focus-store";

// ── Pure converters ─────────────────────────────────────────────────────

/** Canonical markdown form of a single note. The body is the
 *  user's body verbatim — the focus store already accepts
 *  markdown in the textarea, so we don't re-render it here. */
export function toMarkdown(note: Note): string {
  const title = (note.title ?? "").trim() || "Untitled note";
  const body = note.body ?? "";
  // Two blank lines after the title so any md renderer treats
  // them as a proper heading + body, not a paragraph with a
  // dangling "# " prefix on the same line.
  return `# ${title}\n\n${body}`;
}

/** Standalone HTML page for a single note. Inline styles only —
 *  no <link> tags, no external assets — so the file is
 *  portable. The body is rendered through the same logic the
 *  textarea uses (i.e. treated as markdown source) but
 *  intentionally NOT converted to HTML here, because a real
 *  md→html converter would add another dependency. The
 *  <pre> wrapper preserves the user's exact characters
 *  (whitespace, code blocks, etc.) and the <title> keeps
 *  browser tabs labelled. */
export function toHtml(note: Note): string {
  const title = (note.title ?? "").trim() || "Untitled note";
  const body = (note.body ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>
      body { font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; max-width: 720px; margin: 3rem auto; padding: 0 1.25rem; color: #2b302a; background: #f6f4ee; }
      h1 { font-size: 1.8rem; margin: 0 0 1.5rem; }
      pre { white-space: pre-wrap; word-wrap: break-word; font: 14px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; background: #fff; border: 1px solid #e6e2da; border-radius: 6px; padding: 1rem 1.25rem; }
      .meta { color: #888; font-size: 0.8rem; margin-top: 2rem; }
    </style>
  </head>
  <body>
    <h1>${escapeHtml(title)}</h1>
    <pre>${body}</pre>
    <p class="meta">Exported from Zhuoton · ${new Date(note.updatedAt ?? Date.now()).toISOString()}</p>
  </body>
</html>
`;
}

/** Plain-text form. The body keeps its line breaks but loses
 *  the most common markdown noise (`#`, `*`, `_`, fenced code
 *  fences) so the result reads like a note rather than
 *  source. We don't try to be exhaustive — this is a "good
 *  enough for a quick paste" format, not a full md→text
 *  pipeline. */
export function toTxt(note: Note): string {
  const title = (note.title ?? "").trim() || "Untitled note";
  const body = (note.body ?? "")
    // Strip ATX headings at line start: "# ", "## ", ...
    .replace(/^#{1,6}\s+/gm, "")
    // Strip bold/italic markers
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    // Strip inline-code backticks but keep the content
    .replace(/`([^`]+)`/g, "$1")
    // Strip fenced code-block fences (```lang / ```)
    .replace(/^```.*$/gm, "")
    // Strip link syntax but keep the label
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    // Strip blockquote markers
    .replace(/^>\s?/gm, "");
  return `${title}\n${"─".repeat(Math.min(40, Math.max(8, title.length)))}\n\n${body}\n`;
}

/** RFC 4180 escape: double any internal double-quote, then wrap
 *  the value in double quotes. Empty strings stay empty (we
 *  still emit "" so the column count is consistent). */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (s === "") return "";
  return `"${s.replace(/"/g, '""')}"`;
}

/** CSV with one row per note + a header row. Column order is
 *  stable so users can re-import the same export format
 *  later. Newline normalisation: the CSV uses CRLF line
 *  endings per the spec — Excel + Google Sheets both want
 *  this, and most parsers accept it even on macOS/Linux. */
export function toCsv(notes: Note[]): string {
  const header = ["title", "body", "updatedAt", "syncedTo"].map(csvCell).join(",");
  const rows = notes.map((n) =>
    [
      csvCell((n.title ?? "").trim() || "Untitled note"),
      csvCell(n.body ?? ""),
      csvCell(n.updatedAt ?? ""),
      csvCell(n.syncedTo ?? ""),
    ].join(","),
  );
  // BOM keeps Excel happy when the file is opened in
  // non-UTF-8 locales. Doesn't affect parsing.
  return "\uFEFF" + [header, ...rows].join("\r\n") + "\r\n";
}

// ── File download helper ──────────────────────────────────────────────────

/** Map a chosen export format to its (mime, filename) pair.
 *  Filenames are slug-safe: only keep word chars, collapse
 *  runs, fallback to a constant when the title is empty /
 *  punctuation-only. We don't want the user downloading
 *  "My notes ~~~ final (v2).md" and confusing their Downloads
 *  folder. */
const MIME_BY_FORMAT: Record<ExportFormat, { mime: string; ext: string }> = {
  markdown: { mime: "text/markdown;charset=utf-8", ext: "md" },
  html: { mime: "text/html;charset=utf-8", ext: "html" },
  txt: { mime: "text/plain;charset=utf-8", ext: "txt" },
  csv: { mime: "text/csv;charset=utf-8", ext: "csv" },
};

export type ExportFormat = "markdown" | "html" | "txt" | "csv";

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "note"
  );
}

function buildBlob(format: ExportFormat, notes: Note[]): { blob: Blob; filename: string } {
  const { mime, ext } = MIME_BY_FORMAT[format];
  // CSV is always "all notes" (a single-note CSV is rarely
  // useful — a one-row spreadsheet is just a text file with
  // extra steps). The other three are per-note.
  if (format === "csv") {
    const blob = new Blob([toCsv(notes)], { type: mime });
    return { blob, filename: `zhuoton-notes-${new Date().toISOString().slice(0, 10)}.${ext}` };
  }
  // Single-note export path. Falls back to the first note if
  // the caller passed an empty list — guards against a
  // race where the active note was deleted mid-click.
  const note = notes[0];
  const title = note ? (note.title ?? "").trim() || "Untitled note" : "note";
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `${slugify(title)}-${stamp}.${ext}`;
  let body: string;
  switch (format) {
    case "markdown":
      body = note ? toMarkdown(note) : "";
      break;
    case "html":
      body = note ? toHtml(note) : "";
      break;
    case "txt":
      body = note ? toTxt(note) : "";
      break;
  }
  return { blob: new Blob([body], { type: mime }), filename };
}

/** Trigger a browser download for `notes` in `format`. No-op
 *  outside a window context (SSR, tests) — those callers
 *  should consume the pure converters directly. */
export function downloadNotes(format: ExportFormat, notes: Note[]): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (notes.length === 0) return;
  const { blob, filename } = buildBlob(format, notes);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  // The element must be in the DOM for Firefox to honour
  // the click. We append + remove on the next tick.
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Give the browser a beat to start the download before we
  // tear the object URL down. setTimeout(0) is enough on
  // every browser we've shipped to; revoking sooner races
  // the download on Safari.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}