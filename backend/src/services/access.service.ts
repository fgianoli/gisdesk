import { PrismaClient } from '@prisma/client';
import { AuthPayload } from '../middleware/auth';

const prisma = new PrismaClient();

/** ADMIN: tutti i progetti. Altri ruoli: solo quelli di cui sono membri. */
export async function canAccessProject(user: AuthPayload, projectId: string): Promise<boolean> {
  if (user.role === 'ADMIN') return true;
  const membership = await prisma.projectUser.findUnique({
    where: { userId_projectId: { userId: user.userId, projectId } },
  });
  return !!membership;
}

/** Chi ha aperto il ticket vi accede sempre; i ticket SERVICE sono riservati agli amministratori. */
export async function canAccessTicket(
  user: AuthPayload,
  ticket: { projectId: string; creatorId: string; type: string },
): Promise<boolean> {
  if (user.role === 'ADMIN') return true;
  if (ticket.type === 'SERVICE' && user.role !== 'PROJECT_ADMIN') return false;
  if (ticket.creatorId === user.userId) return true;
  return canAccessProject(user, ticket.projectId);
}
