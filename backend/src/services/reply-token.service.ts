import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { env } from '../config/env';

/**
 * Ogni email su un ticket porta un codice firmato, legato a quel ticket e a quel destinatario.
 * Chi risponde lo rimanda indietro (negli header o nel testo citato): così il mittente di una
 * email, che è falsificabile, da solo non basta per scrivere in un ticket.
 */
const sign = (ticketId: string, userId: string) =>
  createHmac('sha256', env.JWT_SECRET).update(`reply:${ticketId}:${userId}`).digest('hex').slice(0, 32);

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TOKEN = new RegExp(`gd\\.(${UUID})\\.(${UUID})\\.([0-9a-f]{32})`, 'gi');

export const replyToken = (ticketId: string, userId: string) => `gd.${ticketId}.${userId}.${sign(ticketId, userId)}`;

export function replyMessageId(ticketId: string, userId: string, from: string): string {
  const domain = /@([\w.-]+)/.exec(from)?.[1] || 'gisdesk.local';
  return `<${replyToken(ticketId, userId)}.${randomBytes(6).toString('hex')}@${domain}>`;
}

export function findReplyToken(text: string): { ticketId: string; userId: string } | null {
  for (const [, ticketId, userId, signature] of text.matchAll(TOKEN)) {
    const expected = Buffer.from(sign(ticketId.toLowerCase(), userId.toLowerCase()));
    if (timingSafeEqual(expected, Buffer.from(signature.toLowerCase()))) {
      return { ticketId: ticketId.toLowerCase(), userId: userId.toLowerCase() };
    }
  }
  return null;
}
