import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

const prisma = new PrismaClient();

export interface AuthPayload {
  userId: string;
  role: string;
}

export const signSession = (user: { id: string; role: string; tokenVersion: number }) =>
  jwt.sign({ userId: user.id, role: user.role, v: user.tokenVersion }, env.JWT_SECRET, { expiresIn: '7d' });

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

/**
 * Verifica il token e rilegge l'utente dal database, così disattivazioni e cambi di ruolo
 * valgono subito e non alla scadenza del token. Un cambio di password chiude le altre sessioni. Restituisce null se la sessione non è valida.
 */
export async function verifySession(token: string): Promise<AuthPayload | null> {
  let userId: string;
  let version: number;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as AuthPayload & { v?: number };
    userId = payload.userId;
    version = payload.v ?? 0;
  } catch {
    return null;
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, active: true, tokenVersion: true } });
  return user?.active && user.tokenVersion === version ? { userId, role: user.role } : null;
}

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token mancante' });
  }

  try {
    const user = await verifySession(header.slice(7));
    if (!user) return res.status(401).json({ error: 'Token non valido' });
    req.user = user;
  } catch {
    return res.status(500).json({ error: 'Errore server' });
  }
  next();
}

export function adminOnly(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Accesso riservato agli admin' });
  }
  next();
}

export const adminOrProjectAdmin = (req: Request, res: Response, next: NextFunction) => {
  if (req.user!.role !== 'ADMIN' && req.user!.role !== 'PROJECT_ADMIN') {
    return res.status(403).json({ error: 'Accesso riservato agli amministratori' });
  }
  next();
};
