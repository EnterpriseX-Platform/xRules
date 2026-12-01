// @ts-check
// The IdP's pages: server-rendered HTML with no script, in the Studio's look (static/idp.css). English only.

/** @param {unknown} s */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c);

/** @param {{ prefix: string, title: string, body: string }} o */
function page(o) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)} · xRules</title><link rel="stylesheet" href="${esc(o.prefix)}/static/idp.css"></head>
<body><main class="card">
<div class="brand"><svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><rect width="32" height="32" fill="#0f62fe"/><path d="M9 9l14 14M23 9L9 23" stroke="#fff" stroke-width="3"/></svg><span>xRules</span></div>
${o.body}</main></body></html>`;
}

/** @param {{ prefix: string, uid: string, app: string, email?: string, error?: string }} o */
export function signinPage(o) {
  const action = `${o.prefix}/signin/${o.uid}`;
  return page({ prefix: o.prefix, title: "Sign in", body: `
<h1>Sign in</h1>
<p class="sub">to ${esc(o.app)}</p>
${o.error ? `<div class="error" role="alert">${esc(o.error)}</div>` : ""}
<form method="post" action="${esc(action)}" autocomplete="on">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" required autocomplete="username" value="${esc(o.email)}"${o.email ? "" : " autofocus"}>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" required autocomplete="current-password"${o.email ? " autofocus" : ""}>
  <button type="submit" class="primary">Sign in</button>
</form>
<form method="post" action="${esc(action)}"><button type="submit" name="cancel" value="1" class="ghost">Cancel</button></form>` });
}

/** @param {{ prefix: string, title: string, back?: string, form?: string }} o */
export function problemPage(o) {
  return page({ prefix: o.prefix, title: o.title, body: `<h1>${esc(o.title)}</h1>${o.form ? `${o.form}<button type="submit" form="op.logoutForm" class="primary" name="logout" value="yes">Sign out</button>` : ""}${o.back ? `<a class="link" href="${esc(o.back)}">Back to xRules</a>` : ""}` });
}
