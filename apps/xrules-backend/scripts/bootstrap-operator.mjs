// Platform operator setup links, run inside an API pod by the QA Jenkinsfile. Prints ONLY the link on stdout (the job
// pipes it into a Secret); every other message goes to stderr and never holds a link or token.
//   node scripts/bootstrap-operator.mjs status  <email>   facts only: operators, whether the e-mail exists, is an operator, has a password
//   node scripts/bootstrap-operator.mjs create  <email>   first operator: only when no operator exists         (exit 10 = exists, 11 = refused)
//   node scripts/bootstrap-operator.mjs reissue <email>   new one-time link for an operator who never set a password (exit 12 = refused)
const [mode, raw] = process.argv.slice(2);
const email = String(raw || '').trim().toLowerCase();
if (!['status', 'create', 'reissue'].includes(mode) || !/^[^\s@]+@[^\s@]+$/.test(email)) { console.error('usage: status|create|reissue <email>'); process.exit(2); }
const { prisma } = await import('../dist/config/database.js');
const say = (m) => console.error(`platform bootstrap: ${m}`);
try {
  const ops = await prisma.user.count({ where: { isSystemAdmin: true } });
  const u = await prisma.user.findUnique({ where: { email }, select: { id: true, isSystemAdmin: true, password: true, disabled: true } });
  const member = u ? await prisma.workspaceMember.count({ where: { userId: u.id } }) : 0;
  const pending = u ? await prisma.systemSetting.count({ where: { key: { startsWith: 'operator-setup:' }, value: { path: ['userId'], equals: u.id } } }).catch(() => -1) : 0;
  if (mode === 'status') {
    // the existing operators: e-mail, password set, sign-in codes enrolled (no tokens, no links)
    const list = await prisma.user.findMany({ where: { isSystemAdmin: true }, select: { id: true, email: true, password: true, disabled: true }, orderBy: { email: 'asc' } });
    for (const o of list) {
      const totp = await prisma.systemSetting.count({ where: { key: `operator-totp:${o.id}` } }).catch(() => 0);
      say(`operator ${o.email}: password set=${!!o.password}, 2FA enrolled=${totp > 0}, disabled=${o.disabled}`);
    }
    say(`operators=${ops}; ${email}: ${u ? `exists, operator=${u.isSystemAdmin}, password set=${!!u.password}, disabled=${u.disabled}, tenant member=${member > 0}, open setup links=${pending}` : 'no such user'}`);
    process.exit(0);
  }
  const { inviteOperator } = await import('../dist/services/platform.service.js');
  if (mode === 'create') {
    if (ops) { say(`already exists: ${ops} platform operator(s); nothing created`); process.exit(10); }
    if (u && member) { say(`refused: ${email} is a tenant member; operators are separate accounts`); process.exit(11); }
  } else {
    if (!u) { say(`refused: no user ${email}`); process.exit(12); }
    if (!u.isSystemAdmin) { say(`refused: ${email} is not a platform operator`); process.exit(12); }
    if (u.password) { say(`refused: ${email} has already set a password (use the normal reset)`); process.exit(12); }
    if (member) { say(`refused: ${email} is a tenant member`); process.exit(12); }
    // older unused links of this operator stop working
    await prisma.systemSetting.deleteMany({ where: { key: { startsWith: 'operator-setup:' }, value: { path: ['userId'], equals: u.id } } }).catch(() => {});
  }
  const r = await inviteOperator({ email }, { userId: 'bootstrap', email: 'jenkins bootstrap' });
  process.stdout.write(r.setupUrl);
  say(mode === 'create' ? `created operator ${email}` : `new setup link for ${email}`);
} catch (e) {
  say(`refused: ${e instanceof Error ? e.message : 'failed'}`);
  process.exitCode = 11;
} finally {
  await prisma.$disconnect().catch(() => {});
}
