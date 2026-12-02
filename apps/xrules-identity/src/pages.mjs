// @ts-check
// The IdP's pages: server-rendered HTML with no script, in the Studio login's look (static/idp.css). English only.
// Sign-in is one screen: e-mail and password together; a wrong pair gets one line that never
// tells which accounts exist. Operators then give their 2FA code.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
// the stylesheet's address carries its hash, so a new release is never shown with a cached old one
const CSS_V = createHash("sha256").update(readFileSync(new URL("../static/idp.css", import.meta.url))).digest("hex").slice(0, 10);

/** @param {unknown} s */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c);

const ARROW = `<svg viewBox="0 0 32 32" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M18 6l-1.43 1.39L24.15 15H4v2h20.15l-7.58 7.57L18 26l10-10z"/></svg>`;
const LOGO_SM = `<svg viewBox="0 0 32 32" width="20" height="20" fill="none" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="7" fill="#0f62fe"/><path d="M10 10 L16 16 M22 10 L10 22 M16 16 L22 22" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const LOGO = `<svg viewBox="0 0 32 32" width="32" height="32" fill="none" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="7" fill="#0f62fe"/><path d="M10 10 L16 16 M22 10 L10 22 M16 16 L22 22" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** @param {{ prefix: string, title: string, body: string }} o */
function page(o) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)} · xRules</title><link rel="stylesheet" href="${esc(o.prefix)}/static/idp.css?v=${CSS_V}"></head>
<body><header class="shell">${LOGO_SM}<span>x<b>Rules</b></span></header>
<main class="wrap"><div class="card">
${o.body}</div></main></body></html>`;
}

/** One screen: e-mail and password together. Focus on Password when the e-mail is already known (login_hint).
 * @param {{ prefix: string, uid: string, app: string, email?: string, error?: string }} o */
export function signinPage(o) {
  const action = `${o.prefix}/signin/${o.uid}`;
  const known = !!o.email;
  return page({ prefix: o.prefix, title: "Sign in", body: `
<form method="post" action="${esc(action)}" class="login">
  <div class="pad">
  <h1>Log in to xRules</h1>
  <input type="hidden" name="step" value="password">
  <div class="stack">
  <div><label for="email">Email</label>
  <input id="email" name="email" type="email" required autocomplete="username"${known ? "" : " autofocus"} value="${esc(o.email)}"></div>
  <div><label for="password">Password</label>
  <input id="password" name="password" type="password" required autocomplete="current-password"${known ? " autofocus" : ""}${o.error ? ' aria-invalid="true" aria-describedby="err"' : ""}>
  </div>
  ${o.error ? `<p id="err" class="notice" role="alert">${esc(o.error)}</p>` : ""}
  </div></div>
  <button type="submit" class="go"><span>Sign in</span>${ARROW}</button>
</form>` });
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

/** Operators, step 3: the code from the authenticator app. @param {{ prefix: string, uid: string, pending: string, email: string, error?: string }} o */
export function codePage(o) {
  const action = `${o.prefix}/signin/${o.uid}`;
  return page({ prefix: o.prefix, title: "Sign in", body: `
<h1>Sign in</h1>
<p class="who">${esc(o.email)}</p>
<form method="post" action="${esc(action)}" class="stack">
  <input type="hidden" name="step" value="code"><input type="hidden" name="pending" value="${esc(o.pending)}">
  <div><label for="code">Code from your authenticator app</label>
  <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus maxlength="6"${o.error ? ' aria-invalid="true" aria-describedby="err"' : ""}>
  ${o.error ? `<p id="err" class="error" role="alert">${esc(o.error)}</p>` : ""}</div>
  <button type="submit" class="primary">Sign in</button>
</form>` });
}

/** Operators, first sign-in: add xRules to an authenticator app, then confirm one code (or skip, when optional).
 * @param {{ prefix: string, uid: string, pending: string, email: string, secret: string, uri: string, error?: string, canSkip?: boolean }} o */
export function enrolPage(o) {
  const action = `${o.prefix}/signin/${o.uid}`;
  return page({ prefix: o.prefix, title: "Set up sign-in codes", body: `
<h1>Set up sign-in codes</h1>
<p class="who">${esc(o.email)}</p>
<div class="stack"><div><label>Key for your authenticator app</label><p class="mono select">${esc(o.secret.replace(/(.{4})/g, "$1 ").trim())}</p></div>
<div><label>Or this address</label><p class="mono select small">${esc(o.uri)}</p></div></div>
<form method="post" action="${esc(action)}" class="stack">
  <input type="hidden" name="step" value="enrol"><input type="hidden" name="pending" value="${esc(o.pending)}">
  <div><label for="code">Code from the app</label>
  <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus maxlength="6"${o.error ? ' aria-invalid="true" aria-describedby="err"' : ""}>
  ${o.error ? `<p id="err" class="error" role="alert">${esc(o.error)}</p>` : ""}</div>
  <button type="submit" class="primary">Confirm</button>
</form>${o.canSkip ? `
<form method="post" action="${esc(action)}" class="foot">
  <input type="hidden" name="step" value="skip"><input type="hidden" name="pending" value="${esc(o.pending)}">
  <button type="submit" class="link">Skip for now</button>
</form>` : ""}` });
}

/** One-time setup link: choose a password. @param {{ prefix: string, token: string, email: string, error?: string }} o */
export function setupPage(o) {
  const action = `${o.prefix}/setup/${o.token}`;
  return page({ prefix: o.prefix, title: "Choose a password", body: `
<h1>Choose a password</h1>
<p class="who">${esc(o.email)}</p>
<form method="post" action="${esc(action)}" class="stack">
  <input type="hidden" name="email" value="${esc(o.email)}" autocomplete="username">
  <div><label for="password">New password</label><input id="password" name="password" type="password" required minlength="12" autocomplete="new-password" autofocus></div>
  <div><label for="again">New password again</label><input id="again" name="again" type="password" required minlength="12" autocomplete="new-password"${o.error ? ' aria-invalid="true" aria-describedby="err"' : ""}>
  ${o.error ? `<p id="err" class="error" role="alert">${esc(o.error)}</p>` : ""}</div>
  <button type="submit" class="primary">Save password</button>
</form>` });
}
