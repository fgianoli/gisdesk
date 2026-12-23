import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import speakeasy from 'speakeasy';
import { env } from '../config/env';
import { authMiddleware } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { loginSchema } from '../middleware/schemas';
import { logAudit } from './audit.routes';

const router = Router();
const prisma = new PrismaClient();

router.post('/login', validate(loginSchema), async (req, res) => {
  try {
    const { email, password, code } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.active) {
      return res.status(401).json({ error: 'Credenziali non valide' });
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return res.status(401).json({ error: 'Credenziali non valide' });
    }

    const tfa = await prisma.twoFactorAuth.findUnique({ where: { userId: user.id } });
    if (tfa?.enabled) {
      if (!code) return res.json({ twoFactorRequired: true });
      if (!speakeasy.totp.verify({ secret: tfa.secret, encoding: 'base32', token: code, window: 1 })) {
        return res.status(401).json({ error: 'Codice di verifica non valido' });
      }
    }

    const token = jwt.sign({ userId: user.id, role: user.role }, env.JWT_SECRET, { expiresIn: '7d' });
    const { password: _, ...userWithoutPassword } = user;
    await logAudit(prisma, user.id, 'USER_LOGIN', 'User', user.id, `Login: ${user.email}`, req.ip || undefined);
    res.json({ token, user: userWithoutPassword });
  } catch (err) {
    res.status(500).json({ error: 'Errore server' });
  }
});

router.get('/me', authMiddleware, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { id: true, email: true, name: true, role: true, active: true, createdAt: true },
    });
    if (!user) return res.status(404).json({ error: 'Utente non trovato' });
    res.json(user);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
