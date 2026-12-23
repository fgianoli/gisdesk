import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser, ParsedMail } from 'mailparser';
import { PrismaClient } from '@prisma/client';
import { MAX_UPLOAD_MB, UPLOADS_DIR, allowedMimetype, storedFilename } from '../middleware/upload';
import { logAudit } from '../routes/audit.routes';
import { canAccessTicket } from './access.service';
import { addComment } from './comment.service';
import { REPLY_MARKER } from './email.service';
import { findReplyToken } from './reply-token.service';
import { getInboundConfig, InboundConfig } from './settings.service';

const prisma = new PrismaClient();

const MAX_TEXT = 20_000;
const MAX_MAIL_BYTES = 40 * 1024 * 1024;
const POLL_MS = 60_000;

/** Tiene solo il testo nuovo, senza la citazione dell'email a cui si risponde. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let end = lines.length;
  const marker = lines.findIndex((l) => l.includes(REPLY_MARKER));
  if (marker >= 0) end = marker;

  const isIntro = (i: number) => {
    // "Il giorno ... ha scritto:" può andare a capo, quindi si guardano fino a tre righe insieme
    const joined = lines.slice(i, i + 3).join(' ').trim();
    return (
      /^>?\s*(Il|On|El|Le)\b.{5,200}?(ha scritto|wrote|escribió|a écrit)\s*:/i.test(joined) ||
      /^\s*-{2,}\s*(Messaggio originale|Original Message|Messaggio inoltrato|Forwarded message)/i.test(lines[i]) ||
      /^\s*_{10,}\s*$/.test(lines[i]) ||
      (/^\s*\*?(Da|From|De)\s*:\*?\s/i.test(lines[i]) && /\b(Inviato|Data|Sent|Date|Enviado)\s*:/i.test(joined))
    );
  };
  for (let i = 0; i < end; i++) {
    if (isIntro(i)) { end = i; break; }
  }
  const kept = lines.slice(0, end);
  while (kept.length && /^\s*(>.*)?$/.test(kept[kept.length - 1])) kept.pop();
  return kept.join('\n').trim();
}

/** Per le email senza parte testuale. Volutamente semplice: arriva da fuori e non serve la formattazione. */
export function htmlToText(html: string): string {
  const entities: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", agrave: 'à', egrave: 'è', eacute: 'é', igrave: 'ì', ograve: 'ò', ugrave: 'ù', rsquo: '’' };
  return html
    .slice(0, 500_000)
    .replace(/<(style|script|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/[\r\n\t ]+/g, ' ')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d|blockquote)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d{1,6});/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; })
    .replace(/&(\w+);/g, (m, name) => entities[name.toLowerCase()] ?? m)
    .split('\n').map((l) => l.trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const toHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('');

const isAutomatic = (mail: ParsedMail) => {
  const header = (name: string) => String(mail.headers.get(name) ?? '').toLowerCase();
  const auto = header('auto-submitted');
  return (auto && auto !== 'no') || !!header('x-autoreply') || !!header('x-autorespond')
    || ['bulk', 'junk', 'list', 'auto_reply'].includes(header('precedence')) || mail.headers.has('list-id');
};

type Outcome = { status: 'ACCEPTED' | 'IGNORED' | 'REJECTED'; detail?: string; ticketId?: string };

async function handleMail(mail: ParsedMail): Promise<Outcome> {
  if (isAutomatic(mail)) return { status: 'IGNORED', detail: 'Risposta automatica o lista' };

  const references = [mail.inReplyTo, ...(Array.isArray(mail.references) ? mail.references : [mail.references])];
  const body = mail.text || htmlToText(mail.html || '');
  const ref = findReplyToken([...references, body, mail.html || ''].filter(Boolean).join('\n'));
  if (!ref) return { status: 'IGNORED', detail: 'Non è la risposta a un ticket' };

  const [ticket, user] = await Promise.all([
    prisma.ticket.findUnique({ where: { id: ref.ticketId }, include: { project: { select: { id: true, name: true } } } }),
    prisma.user.findUnique({ where: { id: ref.userId } }),
  ]);
  if (!ticket) return { status: 'REJECTED', detail: 'Il ticket non esiste più' };
  const ticketId = ticket.id;
  if (!user?.active) return { status: 'REJECTED', detail: 'Utente disattivato', ticketId };
  const senders = mail.from?.value.map((a) => a.address?.toLowerCase()) ?? [];
  if (senders.length !== 1 || senders[0] !== user.email.toLowerCase()) {
    return { status: 'REJECTED', detail: `Inviata da un indirizzo diverso da ${user.email}`, ticketId };
  }
  if (!(await canAccessTicket({ userId: user.id, role: user.role }, ticket))) {
    return { status: 'REJECTED', detail: 'Accesso negato al ticket', ticketId };
  }

  let html = toHtml(stripQuotedReply(body).slice(0, MAX_TEXT));
  const skipped: string[] = [];
  let saved = 0;
  for (const file of mail.attachments) {
    // Loghi e icone delle firme
    if (file.related && file.size < 15 * 1024) continue;
    const name = file.filename || `allegato.${file.contentType.split('/')[1] || 'bin'}`;
    const mimetype = allowedMimetype(name);
    if (!mimetype || file.size > MAX_UPLOAD_MB * 1024 * 1024) { skipped.push(name); continue; }
    const filename = storedFilename(name);
    await fs.writeFile(path.join(UPLOADS_DIR, filename), file.content);
    const id = randomUUID();
    await prisma.ticketAttachment.create({
      data: { id, ticketId, uploadedById: user.id, filename, originalName: name, mimetype, size: file.size },
    });
    saved++;
    if (/^image\/(jpeg|png|gif|webp)$/.test(mimetype)) {
      html += `<p><img data-attachment-id="${id}" alt="${name.replace(/["<>&]/g, '_')}"></p>`;
    } else {
      html += toHtml(`Allegato: ${name}`);
    }
  }
  if (skipped.length) html += toHtml(`File non accettati (tipo o dimensione): ${skipped.join(', ')}`);
  if (!html) return { status: 'IGNORED', detail: 'Risposta vuota', ticketId };

  await addComment(ticket, user.id, html);
  await logAudit(prisma, user.id, 'COMMENT_ADDED', 'Ticket', ticketId, `Risposta via email a: ${ticket.title}`);
  return { status: 'ACCEPTED', detail: saved ? `${saved} allegati` : undefined, ticketId };
}

export async function processRawMail(source: Buffer): Promise<Outcome> {
  const mail = await simpleParser(source, { skipImageLinks: true, skipHtmlToText: true, skipTextToHtml: true });
  const sender = mail.from?.value[0]?.address || 'sconosciuto';
  const messageId = mail.messageId || `${sender}:${mail.date?.toISOString()}:${mail.subject}`;
  if (await prisma.inboundEmail.findUnique({ where: { messageId } })) return { status: 'IGNORED', detail: 'Già elaborata' };

  const outcome = await handleMail(mail);
  // Le email che non riguardano i ticket non vengono registrate: la casella può essere usata anche per altro
  if (outcome.ticketId || outcome.status !== 'IGNORED') {
    await prisma.inboundEmail.create({
      data: { messageId, sender, subject: mail.subject || '', ...outcome, detail: outcome.detail ?? null },
    });
  }
  return outcome;
}

const imapClient = (config: InboundConfig) =>
  new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.port === 993,
    auth: { user: config.user, pass: config.pass },
    logger: false,
  });

/** Prova l'accesso e restituisce quante email non lette ci sono. */
export async function testInbound(config: InboundConfig): Promise<number> {
  const client = imapClient(config);
  client.on('error', () => {});
  await client.connect();
  try {
    const status = await client.status('INBOX', { unseen: true });
    return (status && status.unseen) || 0;
  } finally {
    await client.logout().catch(() => {});
  }
}

export async function pollInbox(): Promise<number> {
  const config = await getInboundConfig();
  if (!config) return 0;
  const client = imapClient(config);
  client.on('error', (err) => console.error('[EMAIL IN]', err.message));
  await client.connect();
  let accepted = 0;
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = (await client.search({ seen: false, since: new Date(Date.now() - 7 * 86400_000) }, { uid: true })) || [];
      for (const uid of uids) {
        // La lettura non segna il messaggio come letto: lo si fa solo per quelli dei ticket
        const info = await client.fetchOne(String(uid), { size: true }, { uid: true });
        if (!info || (info.size ?? 0) > MAX_MAIL_BYTES) continue;
        const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!message || !message.source) continue;
        try {
          const outcome = await processRawMail(message.source);
          if (outcome.status === 'ACCEPTED') accepted++;
          if (outcome.ticketId) await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
        } catch (err: any) {
          console.error(`[EMAIL IN] Messaggio ${uid} non elaborato: ${err.message}`);
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return accepted;
}

export function startInboundJob() {
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const n = await pollInbox();
      if (n) console.log(`[EMAIL IN] ${n} risposte aggiunte ai ticket`);
    } catch (err: any) {
      console.error('[EMAIL IN]', err.responseText || err.message);
    } finally {
      running = false;
    }
  }, POLL_MS);
}
