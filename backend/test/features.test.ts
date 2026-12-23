import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'http';
import { createHmac } from 'crypto';
import { AddressInfo } from 'net';
import { simpleParser } from 'mailparser';
import { eventually, fakeSmtp, start } from './helpers';

let t: Awaited<ReturnType<typeof start>>;
let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
let admin: any, anna: any, boss: any, project: string;
const settings = (body: Record<string, string>) => t.call('PUT', '/settings', admin.token, body);
const mailTo = (to: string, subject: RegExp) =>
  eventually(async () => {
    for (const m of smtp.mails) {
      if (m.to !== to) continue;
      const parsed = await simpleParser(m.raw);
      if (subject.test(parsed.subject || '')) return parsed;
    }
    return null;
  }, `email a ${to} con oggetto ${subject}`);
const newTicket = async (title: string, extra = {}) =>
  (await t.call('POST', '/tickets', anna.token, { projectId: project, title, description: 'descrizione di prova', ...extra })).json.id as string;

before(async () => {
  t = await start();
  smtp = await fakeSmtp();
  admin = await t.user('Admin', 'ADMIN');
  anna = await t.user('Anna');
  boss = await t.user('Bruno', 'PROJECT_ADMIN');
  project = (await t.call('POST', '/projects', admin.token, { name: 'Alfa' })).json.id;
  await t.call('POST', `/projects/${project}/members`, admin.token, { userId: anna.id });
  await t.call('POST', `/projects/${project}/members`, admin.token, { userId: boss.id, role: 'MANAGER' });
  await settings({ smtpHost: '127.0.0.1', smtpPort: String(smtp.port), smtpFrom: 'supporto@example.com', imapHost: 'imap.test', imapUser: 'ticket@example.com', imapPass: 'segreta', imapEnabled: 'true' });
});
beforeEach(() => { smtp.mails.length = 0; });
after(() => t.stop());

test('impostazioni: valgono per le email vere e non rivelano le password', async () => {
  const { json, text } = await t.call('GET', '/settings', admin.token);
  assert.equal(json.imapPass, '');
  assert.equal(json.secretsSet.imapPass, true);
  assert.doesNotMatch(text, /segreta/);
  await settings({ imapPass: '' });
  assert.equal((await t.call('GET', '/settings', admin.token)).json.secretsSet.imapPass, true);
  assert.equal((await t.call('POST', '/settings/test-email', admin.token)).status, 200);
  assert.equal((await mailTo(admin.email, /prova/i)).from?.value[0].address, 'supporto@example.com');
});

test('nuovo ticket: email e notifica a chi lo gestisce, conferma a chi lo apre', async () => {
  const id = await newTicket('Stampa <b>rotta</b>');
  const mail = await mailTo(boss.email, /Nuovo ticket/);
  assert.match(String(mail.html), /Stampa &lt;b&gt;rotta/);
  assert.match(String(mail.html), new RegExp(`http://gisdesk.test/tickets/${id}`));
  await mailTo(anna.email, /Ticket ricevuto/);
  assert.equal(smtp.mails.filter((m) => m.to === anna.email).length, 1);
  await eventually(() => t.prisma.notification.findFirst({ where: { userId: boss.id, type: 'TICKET_CREATED' } }), 'notifica al gestore');
});

test('progetto senza gestori: il nuovo ticket arriva agli admin', async () => {
  const orphan = (await t.call('POST', '/projects', admin.token, { name: 'Senza gestore' })).json.id;
  await t.call('POST', `/projects/${orphan}/members`, admin.token, { userId: anna.id });
  await newTicket('Nessuno mi guarda', { projectId: orphan });
  await mailTo(admin.email, /Nessuno mi guarda/);
});

test('commenti: email ai partecipanti, non all\'autore; note interne solo nel sito', async () => {
  const id = await newTicket('Commenti');
  await mailTo(boss.email, /Commenti/);
  await mailTo(anna.email, /Commenti/);
  smtp.mails.length = 0;
  await t.call('POST', `/tickets/${id}/comments`, boss.token, { content: '<p>Ci guardo <img data-attachment-id="x" alt="y"></p>' });
  const mail = await mailTo(anna.email, /Nuovo commento/);
  assert.match(String(mail.html), /Ci guardo <em>\[immagine nel ticket\]/);
  assert.equal(smtp.mails.some((m) => m.to === boss.email), false);

  smtp.mails.length = 0;
  await t.call('POST', `/tickets/${id}/comments`, admin.token, { content: 'solo per noi', isInternal: true });
  await eventually(() => t.prisma.notification.findFirst({ where: { userId: boss.id, title: { contains: 'Nota interna' } } }), 'notifica interna');
  assert.equal(await t.prisma.notification.count({ where: { userId: anna.id, body: { contains: 'solo per noi' } } }), 0);
  assert.equal(smtp.mails.length, 0);
});

test('cambio di stato e assegnazione avvisano le persone giuste', async () => {
  const id = await newTicket('Stati');
  await t.call('PUT', `/tickets/${id}`, admin.token, { status: 'IN_PROGRESS', assigneeId: boss.id });
  await mailTo(anna.email, /in lavorazione: Stati/);
  await mailTo(boss.email, /assegnato a te: Stati/);
  await eventually(() => t.prisma.notification.findFirst({ where: { userId: anna.id, type: 'TICKET_STATUS' } }), 'notifica di stato');
});

test('risposta via email: testo, immagini e controlli sul mittente', async () => {
  const { processRawMail } = await import('../src/services/inbound.service');
  const id = await newTicket('Rispondimi');
  await mailTo(anna.email, /Ticket ricevuto: Rispondimi/);
  await t.call('POST', `/tickets/${id}/comments`, boss.token, { content: 'Mi mandi una foto?' });
  const original = await mailTo(anna.email, /Nuovo commento/);
  assert.equal(original.replyTo?.value[0].address, 'ticket@example.com');

  let n = 0;
  const reply = (o: { from?: string; ref?: string; body?: string; headers?: string; png?: number } = {}) => Buffer.from([
    `From: Anna <${o.from ?? anna.email}>`, 'To: ticket@example.com', 'Subject: Re: Rispondimi', `Message-ID: <r${++n}@example.com>`,
    `In-Reply-To: ${o.ref ?? original.messageId}`, ...(o.headers ? [o.headers] : []), 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=B', '',
    '--B', 'Content-Type: text/plain; charset=utf-8', '', o.body ?? 'Eccola <script>\n\nGrazie\n\nIl giorno mer 23 dic 2026 alle ore 10:00 Supporto\n<supporto@example.com> ha scritto:\n> --- Rispondi sopra questa riga ---\n> vecchio testo', '',
    ...(o.png ? ['--B', 'Content-Type: image/png', 'Content-Disposition: attachment; filename="foto.png"', 'Content-Transfer-Encoding: base64', '', Buffer.alloc(o.png).toString('base64'), ''] : []),
    '--B--', '',
  ].join('\r\n'));

  const good = reply({ png: 2000 });
  assert.equal((await processRawMail(good)).status, 'ACCEPTED');
  assert.equal((await processRawMail(good)).status, 'IGNORED', 'la stessa email non va aggiunta due volte');
  const { json } = await t.call('GET', `/tickets/${id}`, anna.token);
  const last = json.comments.at(-1);
  assert.equal(last.userId, anna.id);
  assert.match(last.content, /Eccola &lt;script&gt;.*Grazie/s);
  assert.doesNotMatch(last.content, /ha scritto|vecchio testo/);
  assert.match(last.content, new RegExp(`data-attachment-id="${json.attachments[0].id}"`));
  await mailTo(boss.email, /Nuovo commento/);

  // Senza codice negli header vale quello nel testo citato
  const token = /gd\.[0-9a-f.-]+/.exec(String(original.html))![0];
  assert.equal((await processRawMail(reply({ ref: '<altro@x>', body: `ok\n\n> Rif. ${token}` }))).status, 'ACCEPTED');

  const forged = original.messageId!.replace(/\.[0-9a-f]{32}\./, `.${'0'.repeat(32)}.`);
  assert.equal((await processRawMail(reply({ from: 'intruso@example.com' }))).status, 'REJECTED');
  assert.equal((await processRawMail(reply({ ref: forged }))).status, 'IGNORED');
  assert.equal((await processRawMail(reply({ headers: 'Auto-Submitted: auto-replied' }))).status, 'IGNORED');
  await t.prisma.projectUser.deleteMany({ where: { userId: anna.id } });
  await t.prisma.ticket.update({ where: { id }, data: { creatorId: boss.id } });
  assert.equal((await processRawMail(reply())).status, 'REJECTED', 'chi non ha più accesso non può scrivere');
  assert.equal(await t.prisma.ticketComment.count({ where: { ticketId: id, userId: anna.id } }), 2);
  await t.call('POST', `/projects/${project}/members`, admin.token, { userId: anna.id });
});

test('citazioni di diversi programmi di posta', async () => {
  const { htmlToText, stripQuotedReply } = await import('../src/services/inbound.service');
  for (const quote of [
    'On Wed, Dec 23, 2026 at 10:00 AM X <x@y.it> wrote:\n> a', '-----Messaggio originale-----\nDa: x', '________________________________\nDa: x\nInviato: ieri',
    'Da: Supporto <x@y.it>\nInviato: mercoledì 23 dicembre 2026 10:00\nA: Anna', '--- Rispondi sopra questa riga ---\nabc',
  ]) assert.equal(stripQuotedReply(`Prima riga\nSeconda\n\n${quote}`), 'Prima riga\nSeconda', quote);
  assert.equal(htmlToText('<head><style>p{}</style></head><p>Perch&eacute; no?<br>Cos&#236; va</p><div>A &lt; B</div>'), 'Perché no?\nCosì va\nA < B');
  assert.equal(stripQuotedReply('Il giorno dopo ha smesso.\nDa: noi è tutto ok'), 'Il giorno dopo ha smesso.\nDa: noi è tutto ok');
});

test('recupero password: link monouso, sessioni chiuse, nessuna fuga di informazioni', async () => {
  const u = await t.user('Carla');
  const unknown = await t.call('POST', '/auth/forgot-password', null, { email: 'nessuno@example.com' });
  const known = await t.call('POST', '/auth/forgot-password', null, { email: 'CARLA@example.com' });
  assert.deepEqual([unknown.status, unknown.json], [known.status, known.json]);
  const mail = await mailTo(u.email, /Reimposta/);
  const token = /reset-password#([\w-]+)/.exec(String(mail.html))![1];
  assert.equal(await t.prisma.passwordResetToken.count({ where: { tokenHash: token } }), 0, 'il token non va salvato in chiaro');
  assert.equal((await t.call('POST', '/auth/reset-password', null, { token, password: 'corta' })).status, 400);
  assert.equal((await t.call('POST', '/auth/reset-password', null, { token, password: 'NuovaPassword1' })).status, 200);
  assert.equal((await t.call('POST', '/auth/reset-password', null, { token, password: 'NuovaPassword2' })).status, 400);
  assert.equal((await t.call('GET', '/tickets', u.token)).status, 401);
  assert.ok((await t.call('POST', '/auth/login', null, { email: u.email, password: 'NuovaPassword1' })).json.token);

  await t.call('POST', '/auth/forgot-password', null, { email: u.email });
  const reset = await eventually(() => t.prisma.passwordResetToken.findFirst({ where: { userId: u.id } }), 'nuovo token');
  await t.prisma.passwordResetToken.update({ where: { id: reset.id }, data: { expiresAt: new Date(0) } });
  const second = await eventually(async () => {
    const all = smtp.mails.filter((m) => m.to === u.email);
    return all.length > 1 ? simpleParser(all.at(-1)!.raw) : null;
  }, 'seconda email');
  const expired = /reset-password#([\w-]+)/.exec(String(second.html))![1];
  assert.equal((await t.call('POST', '/auth/reset-password', null, { token: expired, password: 'NuovaPassword3' })).status, 400);
});

test('SLA: un avviso prima e uno dopo, senza ripetizioni', async () => {
  const { checkSla } = await import('../src/services/sla.service');
  const id = await newTicket('Scadenza');
  await mailTo(boss.email, /Scadenza/);
  await mailTo(anna.email, /Scadenza/);
  const deadline = new Date(Date.now() + 3600_000);
  await t.prisma.ticket.updateMany({ data: { slaDeadline: null } });
  await t.prisma.ticket.update({ where: { id }, data: { slaDeadline: deadline } });
  smtp.mails.length = 0;
  for (let i = 0; i < 3; i++) await checkSla();
  assert.equal(smtp.mails.length, 1);
  for (let i = 0; i < 3; i++) await checkSla(new Date(deadline.getTime() + 1000));
  assert.equal(smtp.mails.length, 2);
  await mailTo(boss.email, /SLA scaduta/);
});

test('webhook: eventi reali, firma e prova', async () => {
  const received: { event: string; signature: string; body: string }[] = [];
  let status = 200;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received.push({ event: String(req.headers['x-gisdesk-event']), signature: String(req.headers['x-gisdesk-signature']), body });
      res.writeHead(status).end();
    });
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  const hook = (await t.call('POST', '/webhooks', admin.token, { name: 'x', url, secret: 's', events: ['ticket.created', 'ticket.closed', 'comment.created'] })).json;
  assert.equal((await t.call('POST', '/webhooks', admin.token, { name: 'x', url: 'file:///etc/passwd', events: ['ticket.created'] })).status, 400);

  const id = await newTicket('Webhook');
  await t.call('PUT', `/tickets/${id}`, admin.token, { status: 'CLOSED' });
  await t.call('POST', `/tickets/${id}/comments`, admin.token, { content: 'interno', isInternal: true });
  await t.call('POST', `/tickets/${id}/comments`, admin.token, { content: 'pubblico' });
  await eventually(async () => received.length >= 3, 'tre eventi');
  assert.deepEqual(received.map((r) => r.event).sort(), ['comment.created', 'ticket.closed', 'ticket.created']);
  assert.equal(received[0].signature, 'sha256=' + createHmac('sha256', 's').update(received[0].body).digest('hex'));
  assert.equal((await t.call('POST', `/webhooks/${hook.id}/test`, admin.token)).status, 200);
  status = 500;
  assert.equal((await t.call('POST', `/webhooks/${hook.id}/test`, admin.token)).status, 502);
  await t.call('DELETE', `/webhooks/${hook.id}`, admin.token);
  server.closeAllConnections();
  server.close();
});

test('campi personalizzati: controlli su tipo, obbligo e progetto', async () => {
  const id = await newTicket('Campi');
  const field = async (body: object) => t.call('POST', '/custom-fields', admin.token, { projectId: project, ...body });
  const choice = (await field({ name: 'Area', fieldType: 'SELECT', options: 'Rete, Software', required: true })).json;
  const number = (await field({ name: 'Quota', fieldType: 'NUMBER' })).json;
  assert.equal((await field({ name: 'X', fieldType: 'SELECT', options: 'una' })).status, 400);
  const save = (values: object[]) => t.call('POST', `/custom-fields/ticket/${id}/values`, anna.token, { values });
  assert.equal((await save([{ customFieldId: choice.id, value: 'Rete' }, { customFieldId: number.id, value: '12.5' }])).status, 200);
  assert.equal((await save([{ customFieldId: choice.id, value: 'Altro' }])).status, 400);
  assert.equal((await save([{ customFieldId: choice.id, value: '' }])).status, 400);
  assert.equal((await save([{ customFieldId: number.id, value: 'abc' }])).status, 400);
  assert.equal((await t.call('GET', `/custom-fields/ticket/${id}`, anna.token)).json.length, 2);
});

test('import CSV: italiano, virgolette, a capo ed errori per riga', async () => {
  const csv = '\uFEFFProgetto;Titolo;Descrizione;Priorità;Stato\r\nalfa;"Primo; con separatore";"riga 1\nriga 2 <x";Alta;Chiuso\r\nIgnoto;Due;;;\r\nAlfa;Tre;;Altissima;\r\nAlfa;Quattro;;;\r\n';
  const fd = new FormData();
  fd.append('file', new Blob([csv]), 'a.csv');
  const { json } = await t.call('POST', '/import/tickets', admin.token, fd);
  assert.equal(json.imported, 2);
  assert.equal(json.errors.length, 2);
  assert.match(json.errors[0], /Riga 3: progetto "Ignoto"/);
  const first = await t.prisma.ticket.findFirstOrThrow({ where: { title: 'Primo; con separatore' } });
  assert.deepEqual([first.priority, first.status], ['HIGH', 'CLOSED']);
  assert.match(first.description, /riga 1<br \/>riga 2 &lt;x/);
});

test('se le email non partono gli admin vengono avvisati una volta sola', async () => {
  await settings({ smtpPort: '1' });
  await newTicket('Posta rotta');
  await eventually(() => t.prisma.notification.findFirst({ where: { userId: admin.id, type: 'MAIL_ERROR' } }), 'avviso agli admin');
  await newTicket('Posta ancora rotta');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await t.prisma.notification.count({ where: { userId: admin.id, type: 'MAIL_ERROR' } }), 1);
  assert.ok((await t.call('GET', '/settings', admin.token)).json.mailFailure.message);
});
