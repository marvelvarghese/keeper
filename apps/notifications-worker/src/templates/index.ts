/**
 * Static email templates for the notifications worker.
 *
 * Spec 14 allows V1 templates to be static files as long as template
 * versions remain traceable — these renderers are the V1 "static files"
 * form, keyed by the same `templateKey` strings the calling workers pass
 * to POST /v1/notifications.
 *
 * Every substitution is HTML-escaped before it reaches the html body, so a
 * hostile value in `templateData` (or a recipient-controlled field such as
 * an email hint) can never inject markup. Renderers only read the fields
 * they need; unknown extra fields are ignored, and unknown template keys
 * return null so the provider can fail the send with a bounded reason
 * instead of delivering an empty message.
 */

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export type TemplateData = Record<string, string | number | boolean | null>;

export interface TemplateRenderOptions {
  /**
   * Product display name used in subjects/footers (e.g. "Keeper").
   * Falls back to neutral copy when not configured so a misconfigured
   * deployment still produces a sensible email.
   */
  brandName?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Stringify a templateData value; null/undefined render as "". */
function str(data: TemplateData, key: string): string {
  const v = data[key];
  if (v === null || v === undefined) return "";
  return String(v);
}

/**
 * Render an ISO timestamp as a human-readable UTC string. Falls back to the
 * raw value when it does not parse — a slightly ugly email beats a failed
 * send.
 */
function formatTimestamp(raw: string): string {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : d.toUTCString();
}

/**
 * Shared shell so all transactional emails look consistent. Body fragments
 * passed in MUST already be escaped.
 */
function htmlShell(title: string, bodyHtml: string, footerLine: string): string {
  return [
    '<!DOCTYPE html><html><body style="margin:0;padding:0;background-color:#f4f4f7;">',
    '<div style="max-width:560px;margin:0 auto;padding:32px 24px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;color:#1a1a2e;">',
    '<div style="background:#ffffff;border-radius:8px;padding:32px;">',
    `<h1 style="margin:0 0 16px;font-size:20px;">${title}</h1>`,
    bodyHtml,
    "</div>",
    `<p style="margin:16px 0 0;font-size:12px;color:#6b6b80;text-align:center;">${footerLine}</p>`,
    "</div></body></html>",
  ].join("");
}

type TemplateRenderer = (data: TemplateData, opts: TemplateRenderOptions) => RenderedEmail;

const renderMagicLink: TemplateRenderer = (data, opts) => {
  const code = str(data, "code");
  const expires = formatTimestamp(str(data, "expiresAt"));
  const brand = opts.brandName ?? "";
  const subject = brand ? `Your ${brand} login code` : "Your login code";
  const expiryLineText = expires ? `This code expires at ${expires}.` : "This code expires shortly.";

  const text = [
    "Use this code to finish signing in:",
    "",
    code,
    "",
    expiryLineText,
    "If you did not request this code, you can safely ignore this email.",
  ].join("\n");

  const html = htmlShell(
    "Finish signing in",
    [
      '<p style="margin:0 0 16px;font-size:14px;">Use this code to finish signing in:</p>',
      `<p style="margin:0 0 16px;font-size:28px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(code)}</p>`,
      `<p style="margin:0 0 8px;font-size:13px;color:#6b6b80;">${escapeHtml(expiryLineText)}</p>`,
      '<p style="margin:0;font-size:13px;color:#6b6b80;">If you did not request this code, you can safely ignore this email.</p>',
    ].join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated security email."),
  );

  return { subject, html, text };
};

/**
 * A link a template may render: an absolute http(s) URL, or "" when the value
 * is anything else. The link arrives as send-only data from a trusted worker,
 * but a template still never writes a `javascript:` (or malformed) href.
 */
function httpUrl(raw: string): string {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return "";
  }
}

const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * A value that goes into the Subject: whitespace runs (CR and LF among them)
 * become one space, control and bidi characters go, and the ends are trimmed.
 * The membership worker already refuses such names; this is defence in depth,
 * so no stored or forwarded name can start a second header line.
 */
function headerSafe(value: string): string {
  return value.replace(/\s+/gu, " ").replace(CONTROL_OR_BIDI, "").replace(/\s+/gu, " ").trim();
}

const renderInvitationCreated: TemplateRenderer = (data, opts) => {
  const role = str(data, "role");
  const orgName = headerSafe(str(data, "orgName"));
  const expires = formatTimestamp(str(data, "expiresAt"));
  // `<app origin>/invite/<token>` (KP-6). Present only at send time: it is
  // never part of the stored template data, so a render from a stored row has
  // no link and falls back to the sign-in sentence.
  const inviteUrl = httpUrl(str(data, "inviteUrl"));
  const brand = opts.brandName ?? "";
  const place = orgName || "a workspace";
  const subject = brand
    ? `You have been invited to ${place} on ${brand}`
    : `You have been invited to ${place}`;
  const roleLineText = role
    ? `You have been invited to join ${place} as ${role}.`
    : `You have been invited to join ${place}.`;
  const expiryLineText = expires ? `The invitation expires at ${expires}.` : "";
  const actionLineText = inviteUrl
    ? "Open this link and sign in with this email address to join:"
    : "Sign in with this email address to view and accept the invitation.";

  const text = [
    roleLineText,
    actionLineText,
    inviteUrl,
    expiryLineText,
    "If you were not expecting this invitation, you can safely ignore this email.",
  ]
    .filter((line) => line.length > 0)
    .join("\n\n");

  const html = htmlShell(
    "You have been invited",
    [
      `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(roleLineText)}</p>`,
      inviteUrl
        ? [
            `<p style="margin:0 0 16px;"><a href="${escapeHtml(inviteUrl)}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#2f6feb;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">Join ${escapeHtml(place)}</a></p>`,
            '<p style="margin:0 0 8px;font-size:13px;color:#6b6b80;">Sign in with this email address. If the button does not work, open this link:</p>',
            `<p style="margin:0 0 16px;font-size:13px;word-break:break-all;"><a href="${escapeHtml(inviteUrl)}" style="color:#2f6feb;">${escapeHtml(inviteUrl)}</a></p>`,
          ].join("")
        : `<p style="margin:0 0 8px;font-size:14px;">${escapeHtml(actionLineText)}</p>`,
      expiryLineText
        ? `<p style="margin:0 0 16px;font-size:13px;color:#6b6b80;">${escapeHtml(expiryLineText)}</p>`
        : "",
      '<p style="margin:0;font-size:13px;color:#6b6b80;">If you were not expecting this invitation, you can safely ignore this email.</p>',
    ].join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."),
  );

  return { subject, html, text };
};

const renderInvitationAccepted: TemplateRenderer = (data, opts) => {
  const role = str(data, "role");
  const brand = opts.brandName ?? "";
  const subject = brand ? `You have joined an organization on ${brand}` : "You have joined an organization";
  const bodyLineText = role
    ? `Your invitation was accepted and you are now a member with the ${role} role.`
    : "Your invitation was accepted and you are now a member of the organization.";

  const text = [
    bodyLineText,
    "If this was not you, contact your organization administrator.",
  ].join("\n\n");

  const html = htmlShell(
    "Welcome aboard",
    [
      `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(bodyLineText)}</p>`,
      '<p style="margin:0;font-size:13px;color:#6b6b80;">If this was not you, contact your organization administrator.</p>',
    ].join(""),
    escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."),
  );

  return { subject, html, text };
};

/**
 * KC-10: "Ada mentioned you in Trip plan", with what was said and a link to
 * the block. `kind` tells a page mention (`page.mentioned`) from a mention in a
 * comment or a reply (`comment.created`). The words are someone's writing:
 * escaped like every substitution, and the link is http(s) or nothing.
 */
function pageNoticeRenderer(heading: (who: string, page: string, kind: string) => string): TemplateRenderer {
  return (data, opts) => {
    const who = headerSafe(str(data, "actorName")) || "Someone";
    const page = headerSafe(str(data, "pageTitle")) || "Untitled";
    const kind = str(data, "kind");
    const snippet = str(data, "snippet").slice(0, 280);
    const link = httpUrl(str(data, "link"));
    const brand = opts.brandName ?? "";
    const title = heading(who, page, kind);
    const subject = title;
    const openLine = link ? "Open it:" : `Open ${page} in ${brand || "the app"} to see it.`;
    const text = [title, snippet ? `"${snippet}"` : "", openLine, link]
      .filter((line) => line.length > 0)
      .join("\n\n");
    const html = htmlShell(
      escapeHtml(title),
      [
        snippet
          ? `<blockquote style="margin:0 0 16px;padding:8px 12px;border-left:3px solid #d0d0dc;font-size:14px;color:#33334d;">${escapeHtml(snippet)}</blockquote>`
          : "",
        link
          ? `<p style="margin:0 0 16px;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#2f6feb;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">Open ${escapeHtml(page)}</a></p>`
          : `<p style="margin:0 0 16px;font-size:14px;">${escapeHtml(openLine)}</p>`,
        '<p style="margin:0;font-size:13px;color:#6b6b80;">You can turn these emails off in your notification settings.</p>',
      ].join(""),
      escapeHtml(brand ? `Sent by ${brand}` : "This is an automated email."),
    );
    return { subject, html, text };
  };
}

const renderPageMentioned = pageNoticeRenderer((who, page) => `${who} mentioned you in ${page}`);
const renderCommentCreated = pageNoticeRenderer((who, page, kind) =>
  kind === "reply" ? `${who} replied in ${page}` : `${who} mentioned you in a comment on ${page}`,
);

/** KB-7: "Reminder: Trip plan", with the words around the date and a link to the block. */
const renderPageReminder = pageNoticeRenderer((_who, page) => `Reminder: ${page}`);
/** KU-4: "Update on Trip plan", with the words an automation was given and a link to the row. */
const renderAutomationNotify = pageNoticeRenderer((_who, page) => `Update on ${page}`);
/** KS-7: "Someone shared Plans with you", for a guest invited by email; `kind` is the role. */
const ROLE_WORDS: Record<string, string> = { view: "can view", comment: "can comment", edit: "can edit", full: "full access" };
const renderPageShared = pageNoticeRenderer((who, page, role) => `${who} shared ${page} with you${ROLE_WORDS[role] ? ` (${ROLE_WORDS[role]})` : ""}`);

const TEMPLATES: Record<string, TemplateRenderer> = {
  "auth.magic_link": renderMagicLink,
  "invitation.created": renderInvitationCreated,
  "invitation.accepted": renderInvitationAccepted,
  // KC-10: Keeper's inbox items by email (pages-worker).
  "page.mentioned": renderPageMentioned,
  "comment.created": renderCommentCreated,
  // KB-7: a reminder on a date in a page (pages-worker's workspace scheduler).
  "page.reminder": renderPageReminder,
  // KU-4: a database automation tells someone (pages-worker).
  "automation.notify": renderAutomationNotify,
  // KS-7: a page shared with an email (pages-worker).
  "page.shared": renderPageShared,
};

/**
 * Render the email for a template key, or null when the key has no
 * registered template. Callers (the provider adapters) MUST treat null as a
 * bounded send failure — never deliver an empty or generic body.
 */
export function renderEmailTemplate(
  templateKey: string,
  templateData: TemplateData,
  opts: TemplateRenderOptions = {},
): RenderedEmail | null {
  const renderer = TEMPLATES[templateKey];
  if (!renderer) return null;
  return renderer(templateData, opts);
}
