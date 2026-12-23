import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import speakeasy from 'speakeasy';
import { start } from './helpers';

let t: Awaited<ReturnType<typeof start>>;
let admin: any, mario: any, luigi: any, gina: any, project: string, other: string, ticket: string, service: string;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const form = (name: string, data: Buffer, extra: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  fd.append('file', new Blob([data]), name);
  return fd;
};

before(async () => {
  t = await start();
  admin = await t.user('Admin', 'ADMIN');
  mario = await t.user('Mario');
  luigi = await t.user('Luigi');
  gina = await t.user('Gina', 'PROJECT_ADMIN');
  project = (await t.call('POST', '/projects', admin.token, { name: 'Alfa' })).json.id;
  other = (await t.call('POST', '/projects', admin.token, { name: 'Beta' })).json.id;
  await t.call('POST', `/projects/${project}/members`, admin.token, { userId: mario.id });
  for (const u of [luigi, gina]) await t.call('POST', `/projects/${other}/members`, admin.token, { userId: u.id });
  ticket = (await t.call('POST', '/tickets', mario.token, { projectId: project, title: 'Ticket uno', description: 'descrizione di prova' })).json.id;
  service = (await t.call('POST', '/tickets', admin.token, { projectId: project, title: 'Servizio', description: 'descrizione di prova', type: 'SERVICE' })).json.id;
});
after(() => t.stop());

test('un membro accede al proprio progetto, un estraneo no', async () => {
  const todo = (await t.call('POST', '/todos', admin.token, { projectId: project, title: 'todo' })).json.id;
  const task = (await t.call('POST', '/timeline', admin.token, { projectId: project, title: 'task', startDate: '2026-01-01', endDate: '2026-02-01' })).json.id;
  const requests: [string, string, unknown?][] = [
    ['GET', `/tickets/${ticket}`], ['PUT', `/tickets/${ticket}`, { title: 'Nuovo titolo' }],
    ['POST', `/tickets/${ticket}/comments`, { content: 'ciao' }], ['GET', `/projects/${project}`],
    ['GET', `/faq/project/${project}`], ['GET', `/faq/documents/project/${project}`], ['GET', `/faq/project-attachments/${project}`],
    ['GET', `/timeline/project/${project}`], ['PUT', `/timeline/${task}`, { status: 'DONE' }],
    ['GET', `/todos/project/${project}`], ['PUT', `/todos/${todo}`, { completed: true }],
    ['GET', `/time-entries/ticket/${ticket}`], ['POST', '/time-entries', { ticketId: ticket, minutes: 5 }],
    ['GET', `/dependencies/ticket/${ticket}`], ['GET', `/custom-fields/project/${project}`],
    ['GET', `/custom-fields/ticket/${ticket}`], ['POST', `/custom-fields/ticket/${ticket}/values`, { values: [] }],
    ['GET', `/templates?projectId=${project}`], ['GET', `/messages/${project}`],
  ];
  for (const [method, url, body] of requests) {
    assert.ok((await t.call(method, url, mario.token, body)).status < 300, `membro ${method} ${url}`);
    for (const stranger of [luigi, gina]) {
      assert.equal((await t.call(method, url, stranger.token, body)).status, 403, `estraneo ${method} ${url}`);
    }
    assert.equal((await t.call(method, url, null, body)).status, 401, `anonimo ${method} ${url}`);
  }
  assert.equal((await t.call('DELETE', `/tickets/${ticket}`, luigi.token)).status, 403);
  assert.equal((await t.call('POST', '/tickets', luigi.token, { projectId: project, title: 'xxx', description: 'descrizione di prova' })).status, 403);
  assert.equal((await t.call('GET', `/tickets/${service}`, mario.token)).status, 403);
});

test('elenco paginato e ricerca restano nei propri progetti', async () => {
  await t.prisma.ticket.createMany({
    data: Array.from({ length: 30 }, (_, i) => ({ projectId: project, creatorId: mario.id, title: `Serie ${i}`, description: 'x' })),
  });
  const p1 = (await t.call('GET', '/tickets?q=serie&page=1&pageSize=20', mario.token)).json;
  const p2 = (await t.call('GET', '/tickets?q=serie&page=2&pageSize=20', mario.token)).json;
  assert.equal(p1.total, 30);
  assert.equal(new Set([...p1.items, ...p2.items].map((x: any) => x.id)).size, 30);
  assert.equal('description' in p1.items[0], false);
  assert.equal((await t.call('GET', '/tickets?q=serie&page=1', luigi.token)).json.total, 0);
  assert.equal((await t.call('GET', `/tickets?projectId=${project}`, luigi.token)).json.length, 0);
  const own = (await t.call('GET', '/tickets', mario.token)).json;
  assert.ok(!own.some((x: any) => x.type === 'SERVICE'));
});

test('allegati: caricamento, accesso, tipi e percorsi', async () => {
  const up = await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('Schermata è 1.png', PNG));
  assert.equal(up.status, 201);
  assert.equal(up.json.originalName, 'Schermata è 1.png');
  assert.equal((await t.call('GET', `/attachments/${up.json.id}`, mario.token)).headers.get('content-type'), 'image/png');
  assert.equal((await t.call('GET', `/attachments/${up.json.id}`, luigi.token)).status, 403);
  assert.equal((await t.call('GET', `/attachments/${up.json.id}`)).status, 401);
  assert.equal((await t.call('GET', `/uploads/${up.json.filename}`)).status, 404);
  assert.equal((await t.call('GET', '/uploads/..%2F..%2Fetc%2Fpasswd')).status, 404);
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, luigi.token, form('a.png', PNG))).status, 403);
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('a.html', PNG))).status, 415);
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('a.png', Buffer.alloc(21 * 1024 * 1024)))).status, 413);
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('foto.HEIC', Buffer.alloc(12 * 1024 * 1024)))).status, 201);
});

test('immagine nel testo con id scelto dal browser', async () => {
  const id = '0a1b2c3d-0a1b-4c2d-8e3f-0a1b2c3d4e5f';
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('a.png', PNG, { id }))).json.id, id);
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('a.png', PNG, { id }))).status, 409);
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('a.png', PNG, { id: '../x' }))).status, 400);
  const comment = await t.call('POST', `/tickets/${ticket}/comments`, mario.token, { content: `<p>x</p><img data-attachment-id="${id}" alt="a.png">` });
  assert.match(comment.json.content, new RegExp(`data-attachment-id="${id}"`));
});

test('note interne e relative immagini nascoste al cliente', async () => {
  const image = await t.call('POST', `/tickets/${ticket}/attachments`, admin.token, form('segreta.png', PNG, { isInternal: 'true' }));
  await t.call('POST', `/tickets/${ticket}/comments`, admin.token, { content: 'NOTA RISERVATA', isInternal: true });
  const client = await t.call('GET', `/tickets/${ticket}`, mario.token);
  assert.doesNotMatch(client.text, /NOTA RISERVATA|segreta\.png/);
  assert.equal((await t.call('GET', `/attachments/${image.json.id}`, mario.token)).status, 403);
  assert.match((await t.call('GET', `/tickets/${ticket}`, admin.token)).text, /NOTA RISERVATA/);
  // Un cliente non può marcare come interno ciò che carica
  assert.equal((await t.call('POST', `/tickets/${ticket}/attachments`, mario.token, form('b.png', PNG, { isInternal: 'true' }))).json.isInternal, false);
});

test('il testo dei commenti viene ripulito', async () => {
  const { json } = await t.call('POST', `/tickets/${ticket}/comments`, mario.token, {
    content: '<p style="text-align:center">a <strong>b</strong></p><img src=x onerror=alert(1)><a href="javascript:alert(1)">x</a><svg onload=alert(1)><script>1</script>',
  });
  assert.doesNotMatch(json.content, /onerror|javascript|svg|script/);
  assert.match(json.content, /text-align:center.*<strong>b<\/strong>/);
});

test('2FA richiesta al login', async () => {
  const u = await t.user('Dora');
  const { secret } = (await t.call('POST', '/2fa/setup', u.token)).json;
  const code = () => speakeasy.totp({ secret, encoding: 'base32' });
  assert.equal((await t.call('POST', '/2fa/enable', u.token, { token: code() })).status, 200);
  const login = (extra = {}) => t.call('POST', '/auth/login', null, { email: u.email, password: t.PASSWORD, ...extra });
  assert.deepEqual((await login()).json, { twoFactorRequired: true });
  assert.equal((await login({ code: '000000' })).status, 401);
  assert.ok((await login({ code: code() })).json.token);
  assert.equal((await t.call('POST', '/2fa/setup', u.token)).status, 400);
});

test('disattivazione, ruolo e cambio password valgono subito', async () => {
  const u = await t.user('Elio', 'PROJECT_ADMIN');
  assert.equal((await t.call('GET', '/todos', u.token)).status, 200);
  await t.call('PUT', `/users/${u.id}`, admin.token, { role: 'CLIENT' });
  assert.equal((await t.call('GET', '/todos', u.token)).status, 403);

  assert.equal((await t.call('PUT', '/profile/me/password', u.token, { currentPassword: 'sbagliata', newPassword: 'NuovaPass1' })).status, 400);
  const changed = await t.call('PUT', '/profile/me/password', u.token, { currentPassword: t.PASSWORD, newPassword: 'NuovaPass1' });
  assert.equal((await t.call('GET', '/tickets', u.token)).status, 401);
  assert.equal((await t.call('GET', '/tickets', changed.json.token)).status, 200);

  await t.call('PUT', `/users/${u.id}`, admin.token, { active: false });
  assert.equal((await t.call('GET', '/tickets', changed.json.token)).status, 401);
  assert.equal((await t.call('GET', `/sse/subscribe?token=${changed.json.token}`)).status, 401);
});

test('le funzioni di amministrazione sono chiuse ai clienti', async () => {
  for (const [method, url] of [
    ['GET', '/settings'], ['PUT', '/settings'], ['GET', '/settings/inbound'], ['POST', '/settings/test-email'], ['POST', '/settings/test-imap'],
    ['GET', '/users'], ['GET', '/audit'], ['GET', '/webhooks'], ['POST', '/import/tickets'], ['POST', '/bulk/tickets'], ['POST', '/custom-fields'],
  ]) {
    assert.equal((await t.call(method, url, mario.token, method === 'GET' ? undefined : {})).status, 403, `${method} ${url}`);
  }
});

test('i limiti di richieste valgono per singolo IP', async () => {
  const from = (ip: string) => t.call('POST', '/auth/login', null, { email: 'a@b.it', password: 'x' }, { 'X-Forwarded-For': `${ip}, 10.255.255.1` });
  for (let i = 0; i < 10; i++) assert.equal((await from('5.5.5.5')).status, 401);
  assert.equal((await from('5.5.5.5')).status, 429);
  assert.equal((await from('6.6.6.6')).status, 401);
});
