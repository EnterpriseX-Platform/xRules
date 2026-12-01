import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const prisma = globalForPrisma.prisma || new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

// Audit rows written while acting as another user, or by an admin skipping a check in testing mode,
// say so (details.actAs / details.testingMode) — every writer goes through here.
if (!(prisma as any).__auditTags) {
  (prisma as any).__auditTags = true;
  prisma.$use(async (params, next) => {
    if (params.model === 'AuditLog' && (params.action === 'create' || params.action === 'createMany')) {
      const { auditTags } = await import('../services/testmode.service.js');
      const tags = auditTags();
      if (tags) {
        const tag = (d: any) => ({ ...d, details: { ...((d.details && typeof d.details === 'object') ? d.details : {}), ...tags } });
        const data = params.args?.data;
        if (data) params.args.data = Array.isArray(data) ? data.map(tag) : tag(data);
      }
    }
    return next(params);
  });
}
