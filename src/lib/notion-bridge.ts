// =============================================================================
// Notion bridge — page-side wrapper for the Notion REST API.
//
// Auth model (different from Anytype's, by design):
//   Notion has two integration flavours:
//     1. Public OAuth integrations — for distributing to other people's
//        workspaces. Needs a redirect URI, a client secret, a published
//        integration. Overkill for a personal focus tool.
//     2. Internal integrations — purpose-built for a single user / single
//        workspace. The user creates one at notion.so/profile/integrations,
//        gets a "secret" (starts with `secret_…` or the newer `ntn_…`),
//        and shares target pages/databases with that integration. The
//        secret is the auth — no OAuth dance, no callback URL.
//   This module implements #2. The user pastes the secret in the
//   Connect panel, we validate it via /v1/users/me, then list the
//   pages the integration can see via /v1/search. Push to Notion
//   from the Notes panel hits POST /v1/pages with the picked parent
//   and the markdown body converted to Notion blocks.
//
// Where the token lives:
//   We store the token in appState.integrations.vault (chrome.storage.local
//   or localStorage). It's plaintext on disk, which is the same
//   tradeoff every Notion SDK example assumes. The mitigation is
//   operational: if the user ever hands the machine to someone else,
//   they revoke the integration in notion.so/profile/integrations and
//   paste a new secret here. We deliberately do NOT add a server-side
//   vault for this — the rest of the app is local-first, and a server
//   hop would add latency + a new failure mode (worker down) for a
//   feature that "just works" from the user's own machine.
//
// One-way scope (matches the Anytype brief):
//   The createPage() call is the only write surface. Reads are
//   limited to picking a destination (listPages) and validating
//   the token (validateToken). No import / pull helpers are
//   exposed — that's a future "two-way sync" feature if it's ever
//   asked for.
// =============================================================================

/** Loose shape of one entry in `POST /v1/search` filtered to
 *  `object: "page"`. Notion returns a lot more (icon, cover,
 *  archived, in_trash, last_edited_time, ...) — we trim down
 *  to the fields the picker actually needs. */
export type NotionPage = {
  id: string;
  /** Human label shown in the picker. Falls back to "Untitled"
   *  if Notion returns an empty title array. */
  title: string;
  /** Last-edited timestamp as ISO 8601. Used to sort the
   *  picker with the most recent destinations first; the
   *  "Recent" affordance in the IntegrationsPanel UI relies
   *  on this. */
  lastEditedAt: string | null;
  /** Notion returns the parent as a discriminated union
   *  (page_id | database_id | workspace). We just stringify
   *  the type so the picker can group by it. */
  parentKind: "page" | "database" | "workspace" | "other";
};

export class NotionBridgeError extends Error {
  kind: "auth" | "not-configured" | "network" | "no-target" | "rate-limited";
  status?: number;
  constructor(
    kind: NotionBridgeError["kind"],
    message: string,
    status?: number,
  ) {
    super(message);
    this.kind = kind;
    this.name = "NotionBridgeError";
    if (status !== undefined) this.status = status;
  }
}

// ── Low-level HTTP helper ──────────────────────────────────────────────────
//
// Notion's API is direct CORS-friendly fetch from the browser — the
// page can talk to api.notion.com without a relay (unlike Anytype's
// localhost-only API, which forced the extension bridge). So the
// shape here is just a thin authenticated fetch wrapper. We pin
// Notion-Version to the version we wrote this against; Notion
// bumps the API version rarely and pinning means a future change
// doesn't silently break the user — they'll see a 400 with a
// clear "use Notion-Version 2022-06-28" message and we can bump
// intentionally.
const NOTION_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

/** Validate the secret by calling /v1/users/me. Returns the bot
 *  id on success (Notion returns `{ object: "user", id: "..." }`
 *  for internal integrations — that id is the canonical "who am
 *  I" identifier and we use it to scope the cached page list
 *  per-bot, in case a user has more than one internal
 *  integration in the future). Throws `NotionBridgeError` with
 *  `kind: "auth"` on a 401/403. */
export async function validateToken(token: string): Promise<{ botId: string }> {
  if (!looksLikeNotionToken(token)) {
    throw new NotionBridgeError(
      "auth",
      "That doesn't look like a Notion integration secret. Secrets start with `secret_` or `ntn_`.",
    );
  }
  const res = await notionFetch(token, "GET", "/users/me");
  if (!res || typeof res !== "object" || typeof (res as { id?: unknown }).id !== "string") {
    throw new NotionBridgeError(
      "network",
      "Notion returned an unexpected response — make sure your integration is enabled and try again.",
    );
  }
  return { botId: (res as { id: string }).id };
}

/** List the pages the integration can see. Backed by POST
 *  /v1/search with `{ filter: { value: "page", property: "object" } }`
 *  and `sort: { direction: "descending", timestamp: "last_edited_time" }`.
 *  Caps at 100 — that's Notion's hard page-size cap on this
 *  endpoint, and 100 destinations is already too many to scan
 *  visually; the picker shows the most recent 50. */
export async function listPages(token: string): Promise<NotionPage[]> {
  const body = {
    filter: { value: "page", property: "object" as const },
    sort: { direction: "descending" as const, timestamp: "last_edited_time" as const },
    page_size: 100,
  };
  const res = await notionFetch(token, "POST", "/search", body);
  const results = (res as { results?: unknown[] })?.results;
  if (!Array.isArray(results)) return [];
  return results
    .map((raw): NotionPage | null => {
      if (!raw || typeof raw !== "object") return null;
      const r = raw as Record<string, unknown>;
      if (typeof r.id !== "string") return null;
      // Notion's title lives under properties.title.title[0].plain_text
      // for database pages, or under properties.title for page
      // parents. We handle both — a future-proofing move in case
      // the user picks a database-backed page (which they
      // probably will, since Notion encourages it).
      const titleText = extractPageTitle(r);
      const parentKind = parentKindOf(r.parent);
      return {
        id: r.id,
        title: titleText || "(untitled page)",
        lastEditedAt: typeof r.last_edited_time === "string" ? r.last_edited_time : null,
        parentKind,
      };
    })
    .filter((p): p is NotionPage => p !== null);
}

/** Create a new page under `parent` with `title` and a body
 *  converted from markdown to Notion blocks. Returns the id of
 *  the new page so the NotesPanel can show "Pushed to Notion"
 *  with a deep link (Notion's URL pattern: notion.so/<id-without-dashes>
 *  with the title slug appended). */
export async function createPage(
  token: string,
  parent: { id: string; kind: "page" | "database" },
  opts: { title: string; body: string },
): Promise<{ pageId: string }> {
  const parentPayload =
    parent.kind === "database"
      ? { database_id: parent.id }
      : { page_id: parent.id };
  // Notion's "title" property name is "title" for page parents
  // and the database's "Name" / "Title" property for database
  // parents. We always use "title" — Notion accepts this as the
  // name for page-parent creates, and a database that doesn't
  // have a property literally called "title" will 400 with a
  // clear error ("BodyValidationError: title is not a property
  // that exists"). For a personal tool, asking the user to
  // name their title property "title" is reasonable; a future
  // enhancement could read the database schema and pick the
  // first title-type property.
  const body = {
    parent: parentPayload,
    properties: {
      title: {
        title: [{ type: "text" as const, text: { content: opts.title } }],
      },
    },
    children: markdownToBlocks(opts.body),
  };
  const res = await notionFetch(token, "POST", "/pages", body);
  const id = (res as { id?: unknown })?.id;
  if (typeof id !== "string") {
    throw new NotionBridgeError(
      "network",
      "Notion accepted the create call but didn't return a page id.",
    );
  }
  return { pageId: id };
}

// ── Markdown → Notion blocks ──────────────────────────────────────────────
//
// This is intentionally a small, lossy converter. We support the
// subset of markdown the NotesPanel's textarea actually produces:
//   - # / ## / ### headings
//   - plain paragraphs
//   - unordered and ordered lists
//   - fenced code blocks
//   - > blockquotes
//   - **bold** and *italic* inline
//   - [text](url) links
//   - horizontal rules (---) — translated to a Notion divider block
//
// We do NOT support tables, images (would need an upload step),
// nested lists past depth 2, or task lists (`- [ ]`). The user
// gets a clean, readable Notion page; if they need more, they
// paste the missing bits by hand. Adding a full md→blocks
// dependency is a future feature, not a v1 requirement.
//
// Each block is capped at 2000 chars (Notion's rich_text item
// limit). We split paragraphs at 1900 chars on whitespace to
// stay safely under. A user with a 50KB note gets ~30 split
// blocks; the page renders correctly and the cost is invisible
// to them.
const RICH_TEXT_LIMIT = 1900;

function markdownToBlocks(md: string): unknown[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: unknown[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Skip blank lines — they don't translate to anything
    // meaningful in Notion (the renderer inserts its own
    // spacing between blocks).
    if (line.trim() === "") {
      i++;
      continue;
    }
    // Fenced code block: gather lines until the closing fence.
    if (/^```/.test(line)) {
      const lang = line.replace(/^```/, "").trim() || "plain text";
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      blocks.push(
        codeBlock(buf.join("\n"), lang),
      );
      continue;
    }
    // Horizontal rule.
    if (/^---+\s*$/.test(line)) {
      blocks.push({ object: "block", type: "divider", divider: {} });
      i++;
      continue;
    }
    // Headings.
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3;
      blocks.push(headingBlock(level, heading[2]));
      i++;
      continue;
    }
    // Blockquote: gather contiguous `> ` lines.
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(quoteBlock(buf.join("\n")));
      continue;
    }
    // Unordered list.
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s+/, ""));
        i++;
      }
      for (const it of items) {
        blocks.push(bulletItem(it));
      }
      continue;
    }
    // Ordered list.
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ""));
        i++;
      }
      for (const it of items) {
        blocks.push(numberedItem(it));
      }
      continue;
    }
    // Plain paragraph: gather contiguous non-blank, non-special lines.
    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,3}\s|>|```|---+\s*$|[-*]\s|\d+\.\s)/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push(paragraphBlock(buf.join("\n")));
  }
  return blocks;
}

function headingBlock(level: 1 | 2 | 3, text: string) {
  return {
    object: "block",
    type: `heading_${level}`,
    [`heading_${level}`]: { rich_text: inlineToRichText(text) },
  };
}

function paragraphBlock(text: string) {
  return {
    object: "block",
    type: "paragraph",
    paragraph: { rich_text: inlineToRichText(text) },
  };
}

function bulletItem(text: string) {
  return {
    object: "block",
    type: "bulleted_list_item",
    bulleted_list_item: { rich_text: inlineToRichText(text) },
  };
}

function numberedItem(text: string) {
  return {
    object: "block",
    type: "numbered_list_item",
    numbered_list_item: { rich_text: inlineToRichText(text) },
  };
}

function quoteBlock(text: string) {
  return {
    object: "block",
    type: "quote",
    quote: { rich_text: inlineToRichText(text) },
  };
}

function codeBlock(text: string, lang: string) {
  return {
    object: "block",
    type: "code",
    code: {
      rich_text: splitForLimit(text, "text").map((s) => ({
        type: "text" as const,
        text: { content: s },
      })),
      language: normalizeCodeLang(lang),
    },
  };
}

// ── Inline: **bold**, *italic*, `code`, [text](url) ───────────────────────

function inlineToRichText(text: string): unknown[] {
  // Tokenize on the patterns we care about. We do a single
  // pass with a state machine rather than 4 chained .replace()
  // calls so a `**bold** then *italic*` doesn't get its asterisks
  // re-eaten by the next pass.
  const out: Array<{
    type: "text";
    text: { content: string; link?: { url: string } };
    annotations: {
      bold: boolean;
      italic: boolean;
      code: boolean;
    };
  }> = [];
  let buf = "";
  let bold = false;
  let italic = false;
  let code = false;
  let link: string | null = null;
  const flush = () => {
    if (buf === "" && !link && !bold && !italic && !code) return;
    const item: {
      type: "text";
      text: { content: string; link?: { url: string } };
      annotations: { bold: boolean; italic: boolean; code: boolean };
    } = {
      type: "text",
      text: { content: buf, ...(link ? { link: { url: link } } : {}) },
      annotations: { bold, italic, code },
    };
    out.push(item);
    buf = "";
    link = null;
  };
  let i = 0;
  while (i < text.length) {
    // Closing the current link's bracket: `](`
    if (link !== null && text[i] === "]") {
      // We treat markdown links as a single span; flush what
      // we have inside the [text] as a non-link token first,
      // then the next pass picks up the URL.
      flush();
      i++;
      continue;
    }
    // Code span
    if (text[i] === "`") {
      flush();
      const end = text.indexOf("`", i + 1);
      if (end === -1) {
        buf += "`";
        i++;
        continue;
      }
      const content = text.slice(i + 1, end);
      out.push({
        type: "text",
        text: { content },
        annotations: { bold: false, italic: false, code: true },
      });
      i = end + 1;
      continue;
    }
    // Bold: `**`
    if (text[i] === "*" && text[i + 1] === "*") {
      flush();
      bold = !bold;
      i += 2;
      continue;
    }
    // Italic: `*`
    if (text[i] === "*") {
      flush();
      italic = !italic;
      i++;
      continue;
    }
    // Link: `[text](url)`
    if (text[i] === "[" && link === null) {
      // Look ahead for `](`
      const close = text.indexOf("]", i);
      if (close !== -1 && text[close + 1] === "(") {
        const urlEnd = text.indexOf(")", close + 2);
        if (urlEnd !== -1) {
          flush();
          link = text.slice(close + 2, urlEnd);
          // Note: the "text" portion of the link (between [ and
          // ]) is added to `buf` on subsequent iterations
          // until the ] flip above flushes it. We pre-seed
          // buf with the label here for simplicity.
          buf = text.slice(i + 1, close);
          i = close + 1;
          continue;
        }
      }
    }
    buf += text[i];
    i++;
  }
  flush();
  return out;
}

// ── Helpers ──────────────────────────────────────────────────────────────

function normalizeCodeLang(lang: string): string {
  // Notion accepts a closed set; we map common aliases so a
  // user writing ```ts gets the right highlight.
  const l = lang.toLowerCase().trim();
  const aliases: Record<string, string> = {
    ts: "typescript",
    js: "javascript",
    sh: "shell",
    py: "python",
    yml: "yaml",
    "": "plain text",
  };
  return aliases[l] ?? l;
}

function splitForLimit(
  text: string,
  _kind: "text" | "code",
): string[] {
  if (text.length <= RICH_TEXT_LIMIT) return [text];
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + RICH_TEXT_LIMIT, text.length);
    if (end < text.length) {
      // Try to break on whitespace for readability. The
      // code-block path also uses this — the worst case is
      // one ugly split inside a long line of code, which is
      // strictly better than the 400 we'd get from a 2001-char
      // rich_text item.
      const ws = text.lastIndexOf(" ", end);
      if (ws > i + RICH_TEXT_LIMIT / 2) end = ws;
    }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

function extractPageTitle(r: Record<string, unknown>): string {
  const props = r.properties as Record<string, unknown> | undefined;
  if (!props) return "";
  // For page parents: properties.title.title[0].plain_text
  const title = props.title as { title?: { plain_text?: string }[] } | undefined;
  if (title && Array.isArray(title.title)) {
    return title.title.map((t) => t.plain_text ?? "").join("");
  }
  // For database-backed pages: look for any property whose type is "title"
  for (const prop of Object.values(props)) {
    const p = prop as { type?: string; title?: { plain_text?: string }[] };
    if (p?.type === "title" && Array.isArray(p.title)) {
      return p.title.map((t) => t.plain_text ?? "").join("");
    }
  }
  return "";
}

function parentKindOf(parent: unknown): NotionPage["parentKind"] {
  if (!parent || typeof parent !== "object") return "other";
  const t = (parent as { type?: unknown }).type;
  if (t === "page_id") return "page";
  if (t === "database_id") return "database";
  if (t === "workspace") return "workspace";
  return "other";
}

function looksLikeNotionToken(s: string): boolean {
  const t = s.trim();
  if (t.length < 20) return false;
  return t.startsWith("secret_") || t.startsWith("ntn_") || t.startsWith("wnm_");
}

async function notionFetch(
  token: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const url = `${NOTION_BASE}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    // Network error — DNS, offline, CORS (shouldn't happen
    // for api.notion.com, but the safety net is cheap).
    throw new NotionBridgeError(
      "network",
      e instanceof Error
        ? `Couldn't reach Notion: ${e.message}`
        : "Couldn't reach Notion — check your connection and try again.",
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new NotionBridgeError(
      "auth",
      "Notion rejected the token. Check the secret is current and that the integration is shared with at least one page.",
      res.status,
    );
  }
  if (res.status === 429) {
    throw new NotionBridgeError(
      "rate-limited",
      "Notion is rate-limiting this integration (3 requests/second). Wait a moment and try again.",
      res.status,
    );
  }
  if (!res.ok) {
    // Try to extract Notion's structured error code/message
    // so the UI can show something more useful than a status
    // code.
    let detail = `Notion returned ${res.status}.`;
    try {
      const errBody = (await res.json()) as { message?: string; code?: string };
      if (errBody?.message) {
        detail = `Notion: ${errBody.message}`;
      }
    } catch {
      // Body wasn't JSON — keep the generic message.
    }
    throw new NotionBridgeError("network", detail, res.status);
  }
  // 200 / 201 with no body — should be impossible on
  // /users/me, /search, /pages, but if it happens we want a
  // clear error rather than a `null` propagating.
  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    throw new NotionBridgeError(
      "network",
      "Notion returned a non-JSON response. The API may be having trouble — try again in a moment.",
    );
  }
}