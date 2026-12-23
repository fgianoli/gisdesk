import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import speakeasy from 'speakeasy';
import { authMiddleware, signSession } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { forgotPasswordSchema, loginSchema, resetPasswordSchema } from '../middleware/schemas';
import { passwordResetEmail, sendEmail } from '../services/email.service';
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

    const token = signSession(user);
    const { password: _, tokenVersion: __, ...userWithoutPassword } = user;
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
      select: { id: true, email: true, name: true, role: true, active: true, language: true, createdAt: true },
    });
    if (!user) return res.status(404).json({ error: 'Utente non trovato' });
    res.json(user);
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

const RESET_MINUTES = 60;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

// Risponde sempre allo stesso modo, per non rivelare quali email sono registrate
router.post('/forgot-password', validate(forgotPasswordSchema), async (req, res) => {
  res.json({ success: true });
  try {
    const user = await prisma.user.findFirst({
      where: { email: { equals: req.body.email, mode: 'insensitive' }, active: true },
    });
    if (!user) return;
    const token = randomBytes(32).toString('base64url');
    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
    await prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000) },
    });
    await logAudit(prisma, user.id, 'PASSWORD_RESET_REQUESTED', 'User', user.id, undefined, req.ip);
    await sendEmail(user.email, await passwordResetEmail(user.name, token, RESET_MINUTES));
  } catch (err) {
    console.error('[RECUPERO PASSWORD]', err);
  }
});

router.post('/reset-password', validate(resetPasswordSchema), async (req, res) => {
  try {
    const tokenHash = hashToken(req.body.token);
    const reset = await prisma.passwordResetToken.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!reset || reset.expiresAt < new Date() || !reset.user.active) {
      return res.status(400).json({ error: 'Link scaduto o già usato. Richiedine uno nuovo.' });
    }
    const password = await bcrypt.hash(req.body.password, 10);
    // La cancellazione conta le righe: due richieste insieme non possono usare lo stesso link
    const { count } = await prisma.passwordResetToken.deleteMany({ where: { tokenHash } });
    if (count === 0) return res.status(400).json({ error: 'Link scaduto o già usato. Richiedine uno nuovo.' });
    await prisma.user.update({ where: { id: reset.userId }, data: { password, tokenVersion: { increment: 1 } } });
    await logAudit(prisma, reset.userId, 'PASSWORD_RESET', 'User', reset.userId, undefined, req.ip);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Errore server' });
  }
});

export default router;
