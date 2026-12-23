import { Request, Response } from 'express';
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

/** Come canAccessProject, ma risponde 403 da sé. Restituisce false se la richiesta va interrotta. */
export async function ensureProjectAccess(req: Request, res: Response, projectId: string): Promise<boolean> {
  if (await canAccessProject(req.user!, projectId)) return true;
  res.status(403).json({ error: 'Accesso negato' });
  return false;
}

/** Come canAccessTicket, ma carica il ticket e risponde 404/403 da sé. */
export async function ensureTicketAccess(req: Request, res: Response, ticketId: string): Promise<boolean> {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: { projectId: true, creatorId: true, type: true },
  });
  if (!ticket) {
    res.status(404).json({ error: 'Ticket non trovato' });
    return false;
  }
  if (await canAccessTicket(req.user!, ticket)) return true;
  res.status(403).json({ error: 'Accesso negato' });
  return false;
}
