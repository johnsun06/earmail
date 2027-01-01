import { authFetch } from "./auth";

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

export type MailHeader = { name: string; value: string };
export type MailListItem = {
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string;
  internalDate: string;
  from: string;
  to: string;
  subject: string;
  unread: boolean;
  hasAttachment: boolean;
};

export type MailMessage = MailListItem & {
  bodyHtml: string;
  bodyText: string;
  attachments: { filename: string; mimeType: string; size: number; attachmentId: string; partId: string }[];
  rawHeaders: MailHeader[];
};

export type Label = { id: string; name: string; type: string };

function header(headers: MailHeader[] | undefined, name: string): string {
  const h = headers?.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h?.value || "";
}

function decodeB64Url(data: string): string {
  const pad = data.length % 4 === 0 ? "" : "=".repeat(4 - (data.length % 4));
  const b64 = (data + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
  headers?: MailHeader[];
};

function walkParts(part: GmailPart | undefined, out: { html: string; text: string; attachments: MailMessage["attachments"] }) {
  if (!part) return;
  const filename = part.filename || "";
  const mime = part.mimeType || "";
  if (filename && part.body?.attachmentId) {
    out.attachments.push({
      filename,
      mimeType: mime,
      size: part.body.size || 0,
      attachmentId: part.body.attachmentId,
      partId: part.partId || "",
    });
  }
  if (part.body?.data) {
    const decoded = decodeB64Url(part.body.data);
    if (mime === "text/html" && !out.html) out.html = decoded;
    if (mime === "text/plain" && !out.text) out.text = decoded;
  }
  for (const child of part.parts || []) walkParts(child, out);
}

function toListItem(msg: {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: { headers?: MailHeader[]; parts?: GmailPart[]; filename?: string; mimeType?: string; body?: GmailPart["body"] };
}): MailListItem {
  const headers = msg.payload?.headers || [];
  const labelIds = msg.labelIds || [];
  const probe = { html: "", text: "", attachments: [] as MailMessage["attachments"] };
  walkParts(msg.payload as GmailPart, probe);
  return {
    id: msg.id,
    threadId: msg.threadId,
    labelIds,
    snippet: msg.snippet || "",
    internalDate: msg.internalDate || "0",
    from: header(headers, "From"),
    to: header(headers, "To"),
    subject: header(headers, "Subject") || "(no subject)",
    unread: labelIds.includes("UNREAD"),
    hasAttachment: probe.attachments.length > 0,
  };
}

export async function listMessages(opts: {
  labelIds?: string[];
  q?: string;
  maxResults?: number;
  pageToken?: string;
}): Promise<{ messages: MailListItem[]; nextPageToken?: string }> {
  const params = new URLSearchParams();
  params.set("maxResults", String(opts.maxResults ?? 40));
  if (opts.pageToken) params.set("pageToken", opts.pageToken);
  if (opts.q) params.set("q", opts.q);
  for (const id of opts.labelIds || []) params.append("labelIds", id);

  const listRes = await authFetch(`${BASE}/messages?${params}`);
  if (!listRes.ok) throw new Error(`Could not load mail (${listRes.status})`);
  const list = (await listRes.json()) as { messages?: { id: string; threadId: string }[]; nextPageToken?: string };
  const ids = list.messages || [];
  if (!ids.length) return { messages: [], nextPageToken: list.nextPageToken };

  // Batch get via parallel metadata fetches (Gmail has no multi-get in REST without batch protocol)
  const detailed = await Promise.all(
    ids.map(async (m) => {
      const res = await authFetch(`${BASE}/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject`);
      if (!res.ok) return null;
      return (await res.json()) as Parameters<typeof toListItem>[0];
    })
  );
  return {
    messages: detailed.filter(Boolean).map((m) => toListItem(m!)),
    nextPageToken: list.nextPageToken,
  };
}

export async function getMessage(id: string): Promise<MailMessage> {
  const res = await authFetch(`${BASE}/messages/${id}?format=full`);
  if (!res.ok) throw new Error(`Could not open message (${res.status})`);
  const msg = (await res.json()) as Parameters<typeof toListItem>[0] & { payload?: GmailPart };
  const bodies = { html: "", text: "", attachments: [] as MailMessage["attachments"] };
  walkParts(msg.payload, bodies);
  const item = toListItem(msg);
  return {
    ...item,
    bodyHtml: bodies.html,
    bodyText: bodies.text || item.snippet,
    attachments: bodies.attachments,
    rawHeaders: msg.payload?.headers || [],
  };
}

export async function listLabels(): Promise<Label[]> {
  const res = await authFetch(`${BASE}/labels`);
  if (!res.ok) throw new Error("Could not load labels");
  const data = (await res.json()) as { labels?: Label[] };
  return data.labels || [];
}

export async function modifyMessage(id: string, add: string[], remove: string[]): Promise<void> {
  const res = await authFetch(`${BASE}/messages/${id}/modify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }),
  });
  if (!res.ok) throw new Error("Could not update message");
}

export async function trashMessage(id: string): Promise<void> {
  const res = await authFetch(`${BASE}/messages/${id}/trash`, { method: "POST" });
  if (!res.ok) throw new Error("Could not move to Trash");
}

export async function batchModify(ids: string[], add: string[], remove: string[]): Promise<void> {
  const res = await authFetch(`${BASE}/messages/batchModify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, addLabelIds: add, removeLabelIds: remove }),
  });
  if (!res.ok) throw new Error("Could not update selected messages");
}

export async function listDrafts(): Promise<{ id: string; message: MailListItem }[]> {
  const res = await authFetch(`${BASE}/drafts?maxResults=50`);
  if (!res.ok) throw new Error("Could not load drafts");
  const data = (await res.json()) as { drafts?: { id: string; message: { id: string } }[] };
  const drafts = data.drafts || [];
  const out: { id: string; message: MailListItem }[] = [];
  for (const d of drafts) {
    const msg = await getMessage(d.message.id);
    out.push({ id: d.id, message: msg });
  }
  return out;
}

export async function sendDraft(draftId: string): Promise<void> {
  const res = await authFetch(`${BASE}/drafts/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: draftId }),
  });
  if (!res.ok) throw new Error("Could not send draft");
}

function toB64Url(raw: string): string {
  const bytes = new TextEncoder().encode(raw);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export type DraftAttachment = { filename: string; mimeType: string; bytes: Uint8Array };

export function buildMime(opts: {
  to: string;
  subject: string;
  body: string;
  attachments?: DraftAttachment[];
  inReplyTo?: string;
  references?: string;
}): string {
  const attachments = opts.attachments || [];
  const headers = [`To: ${opts.to}`, `Subject: ${opts.subject}`, "MIME-Version: 1.0"];
  if (opts.inReplyTo) headers.push(`In-Reply-To: ${opts.inReplyTo}`);
  if (opts.references) headers.push(`References: ${opts.references}`);

  if (!attachments.length) {
    return [...headers, "Content-Type: text/plain; charset=utf-8", "", opts.body].join("\r\n");
  }

  const boundary = "earmail_" + Math.random().toString(16).slice(2);
  const parts = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    opts.body,
  ];
  for (const a of attachments) {
    let bin = "";
    a.bytes.forEach((b) => (bin += String.fromCharCode(b)));
    const b64 = btoa(bin).replace(/.{1,76}/g, (line) => line + "\r\n").trim();
    const safeName = a.filename.replace(/"/g, "");
    parts.push(
      `--${boundary}`,
      `Content-Type: ${a.mimeType || "application/octet-stream"}; name="${safeName}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${safeName}"`,
      "",
      b64
    );
  }
  parts.push(`--${boundary}--`, "");
  return parts.join("\r\n");
}

export async function createDraft(opts: {
  to: string;
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  attachments?: DraftAttachment[];
}): Promise<{ id: string; message: { id: string } }> {
  const raw = toB64Url(
    buildMime({
      to: opts.to,
      subject: opts.subject,
      body: opts.body,
      attachments: opts.attachments,
      inReplyTo: opts.inReplyTo,
      references: opts.references,
    })
  );
  const payload: Record<string, unknown> = { message: { raw } };
  if (opts.threadId) (payload.message as Record<string, unknown>).threadId = opts.threadId;
  const res = await authFetch(`${BASE}/drafts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("Could not create draft");
  return (await res.json()) as { id: string; message: { id: string } };
}

export async function sendRawMime(rawMime: string): Promise<void> {
  const res = await authFetch(`${BASE}/messages/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ raw: toB64Url(rawMime) }),
  });
  if (!res.ok) throw new Error("Could not send email");
}

export async function getAttachment(messageId: string, attachmentId: string): Promise<Uint8Array> {
  const res = await authFetch(`${BASE}/messages/${messageId}/attachments/${attachmentId}`);
  if (!res.ok) throw new Error("Could not download attachment");
  const data = (await res.json()) as { data: string };
  const pad = data.data.length % 4 === 0 ? "" : "=".repeat(4 - (data.data.length % 4));
  const b64 = (data.data + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function looksLikeMissingAttachment(text: string, attachmentCount: number): boolean {
  if (attachmentCount > 0) return false;
  return /\b(i('|’)?ve attached|i have attached|attached (is|are|please find)|see attached|attachment)\b/i.test(text);
}
