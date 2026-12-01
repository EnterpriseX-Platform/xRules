// @ts-check
// The IdP's pages: server-rendered HTML with no script, in the Studio login's look (static/idp.css). English only.
// Sign-in is identifier-first: the e-mail, then the password. Step 2 is shown for any e-mail, so the page never
// tells which accounts exist.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
// the stylesheet's address carries its hash, so a new release is never shown with a cached old one
const CSS_V = createHash("sha256").update(readFileSync(new URL("../static/idp.css", import.meta.url))).digest("hex").slice(0, 10);

/** @param {unknown} s */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c);

const LOGO = `<svg viewBox="0 0 32 32" width="32" height="32" fill="none" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="7" fill="#0f62fe"/><path d="M10 10 L16 16 M22 10 L10 22 M16 16 L22 22" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** @param {{ prefix: string, title: string, body: string }} o */
function page(o) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)} · xRules</title><link rel="stylesheet" href="${esc(o.prefix)}/static/idp.css?v=${CSS_V}"></head>
<body><main class="card">
<div class="brand">${LOGO}<span>xRules</span></div>
${o.body}</main></body></html>`;
}

/** Step 1: the e-mail. @param {{ prefix: string, uid: string, app: string, email?: string, error?: string }} o */
export function identifyPage(o) {
  const action = `${o.prefix}/signin/${o.uid}`;
  return page({ prefix: o.prefix, title: "Sign in", body: `
<h1>Sign in</h1>
<form method="post" action="${esc(action)}" class="stack">
  <input type="hidden" name="step" value="identify">
  <div><label for="email">Email</label>
  <input id="email" name="email" type="email" required autocomplete="username" autofocus value="${esc(o.email)}"${o.error ? ' aria-invalid="true" aria-describedby="err"' : ""}>
  ${o.error ? `<p id="err" class="error" role="alert">${esc(o.error)}</p>` : ""}</div>
  <button type="submit" class="primary">Continue</button>
</form>` });
}

/** Step 2: the password; the e-mail as text with Change. @param {{ prefix: string, uid: string, app: string, email: string, error?: string }} o */
export function passwordPage(o) {
  const action = `${o.prefix}/signin/${o.uid}`;
  return page({ prefix: o.prefix, title: "Sign in", body: `
<h1>Sign in</h1>
<p class="who">${esc(o.email)} <a href="${esc(action)}?change=${encodeURIComponent(o.email)}">Change</a></p>
<form method="post" action="${esc(action)}" class="stack">
  <input type="hidden" name="step" value="password">
  <input type="hidden" name="email" value="${esc(o.email)}" autocomplete="username">
  <div><label for="password">Password</label>
  <input id="password" name="password" type="password" required autocomplete="current-password" autofocus${o.error ? ' aria-invalid="true" aria-describedby="err"' : ""}>
  ${o.error ? `<p id="err" class="error" role="alert">${esc(o.error)}</p>` : ""}</div>
  <button type="submit" class="primary">Sign in</button>
</form>` });
}

/** @param {{ prefix: string, title: string, back?: string, form?: string }} o */
export function problemPage(o) {
  return page({ prefix: o.prefix, title: o.title, body: `<h1>${esc(o.title)}</h1>${o.form ? `${o.form}<button type="submit" form="op.logoutForm" class="primary" name="logout" value="yes">Sign out</button>` : ""}${o.back ? `<p class="foot"><a href="${esc(o.back)}">Back to xRules</a></p>` : ""}` });
}
