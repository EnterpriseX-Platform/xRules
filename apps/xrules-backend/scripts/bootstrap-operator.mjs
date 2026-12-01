// First platform operator, run inside an API pod by the QA Jenkinsfile (PLATFORM_BOOTSTRAP_EMAIL):
//   node scripts/bootstrap-operator.mjs <email>
// Does nothing (exit 0, prints nothing) once any platform operator exists. Otherwise creates the operator without a
// password and prints ONLY the one-time setup link (24 hours), which the job pipes into a Secret. Never logs it.
const email = String(process.argv[2] || '').trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+$/.test(email)) { console.error('bootstrap: give an e-mail address'); process.exit(2); }
const { prisma } = await import('../dist/config/database.js');
try {
  if (await prisma.user.count({ where: { isSystemAdmin: true } })) process.exit(0);
  const { inviteOperator } = await import('../dist/services/platform.service.js');
  const r = await inviteOperator({ email }, { userId: 'bootstrap', email: 'jenkins bootstrap' });
  process.stdout.write(r.setupUrl);
} catch (e) {
  console.error(`bootstrap: ${e instanceof Error ? e.message : 'failed'}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect().catch(() => {});
}
