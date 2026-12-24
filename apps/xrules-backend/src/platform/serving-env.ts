// Which environment of a project this installation serves: the one whose short name or name is XRULES_ENV, and for PROD also one
// with the short name "production". Everything that changes what callers get asks here, so that a roll back reaches the environment
// calls are answered from, whatever its short name is.
import { prisma } from '../config/database.js';

export const servingEnvironment = (projectId: string, name: string) => prisma.environment.findFirst({
  where: { projectId, OR: [{ slug: { equals: name, mode: 'insensitive' } }, { name: { equals: name, mode: 'insensitive' } }, ...(name === 'PROD' ? [{ slug: { equals: 'production', mode: 'insensitive' as const } }] : [])] },
  orderBy: { createdAt: 'asc' },
});
