import { AddressInfo } from 'net';
import { createServer, Server } from 'http';
import os from 'os';
import path from 'path';
import fs from 'fs';

// Vanno impostati prima di caricare l'applicazione
const dbName = new URL(process.env.DATABASE_URL || 'postgresql://x/x').pathname.slice(1);
if (!/test/i.test(dbName)) throw new Error(`I test cancellano i dati: il database deve chiamarsi "...test...", non "${dbName}"`);
process.env.JWT_SECRET = 'segreto-solo-per-i-test';
process.env.UPLOADS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gisdesk-uploads-'));
process.env.FRONTEND_URL = 'http://gisdesk.test';
process.env.SMTP_HOST = '';

export async function start() {
  const { app } = await import('../src/app');
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);

  const server: Server = createServer(app).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  let ip = 0;
  /** Ogni richiesta arriva da un IP diverso, così i limiti non interferiscono con i test. */
  async function call(method: string, url: string, token?: string | null, body?: unknown, headers: Record<string, string> = {}) {
    ip++;
    const form = body instanceof FormData;
    const res = await fetch(base + url, {
      method,
      headers: {
        'X-Forwarded-For': `10.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip & 255}, 10.255.255.1`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* non è JSON */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  const PASSWORD = 'Password1!';
  const bcrypt = (await import('bcryptjs')).default;
  const hash = await bcrypt.hash(PASSWORD, 4);
  async function user(name: string, role: 'ADMIN' | 'CLIENT' | 'PROJECT_ADMIN' = 'CLIENT') {
    const created = await prisma.user.create({ data: { name, email: `${name.toLowerCase()}@example.com`, password: hash, role } });
    const login = await call('POST', '/auth/login', null, { email: created.email, password: PASSWORD });
    return { id: created.id, email: created.email, token: login.json.token as string };
  }

  return {
    prisma, call, user, PASSWORD,
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await prisma.$disconnect();
      // I moduli tengono aperte le proprie connessioni al database
      setTimeout(() => process.exit(), 200).unref();
    },
  };
}

/** Aspetta che un effetto in background (email, notifiche) si verifichi. */
export async function eventually<T>(check: () => Promise<T | null | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 60; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Non è successo: ${what}`);
}

/** Server SMTP minimo che conserva le email ricevute. */
export async function fakeSmtp() {
  const net = await import('net');
  const mails: { to: string; raw: string }[] = [];
  const server = net.createServer((socket) => {
    let data = false, buffer = '', to = '', raw = '';
    socket.write('220 test\r\n');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let i;
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (data) {
          if (line === '.') { data = false; mails.push({ to, raw }); raw = ''; socket.write('250 ok\r\n'); }
          else raw += line + '\r\n';
        } else if (/^DATA/i.test(line)) { data = true; socket.write('354 go\r\n'); }
        else if (/^RCPT TO:/i.test(line)) { to = /<(.+?)>/.exec(line)![1]; socket.write('250 ok\r\n'); }
        else if (/^QUIT/i.test(line)) { socket.end('221 bye\r\n'); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  server.listen(0);
  await new Promise((r) => server.once('listening', r));
  server.unref();
  return { port: (server.address() as AddressInfo).port, mails };
}
