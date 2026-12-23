import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

const prisma = new PrismaClient();

export const DEFAULT_SETTINGS = {
  smtpHost: '',
  smtpPort: '587',
  smtpUser: '',
  smtpPass: '',
  smtpFrom: 'noreply@gisdesk.local',
  appName: 'GISdesk',
  frontendUrl: 'http://localhost:3000',
  appLogo: '',
  imapEnabled: 'false',
  imapHost: '',
  imapPort: '993',
  imapUser: '',
  imapPass: '',
  imapAddress: '',
};
export type SettingKey = keyof typeof DEFAULT_SETTINGS;

/** Password: mai rimandate al browser, si può solo sapere se sono impostate. */
export const SECRET_KEYS: SettingKey[] = ['smtpPass', 'imapPass'];

export async function getSettings(): Promise<Record<SettingKey, string>> {
  const rows = await prisma.systemSetting.findMany();
  const result = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row.key in result) result[row.key as SettingKey] = row.value;
  }
  return result;
}

export interface MailConfig {
  source: 'interfaccia' | '.env';
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
}

/** Se nell'interfaccia c'è un host SMTP vale l'intera configurazione dell'interfaccia, altrimenti il .env. */
export async function getMailConfig(): Promise<MailConfig> {
  const s = await getSettings();
  if (s.smtpHost) {
    return {
      source: 'interfaccia',
      host: s.smtpHost,
      port: parseInt(s.smtpPort, 10) || 587,
      user: s.smtpUser,
      pass: s.smtpPass,
      from: s.smtpFrom && s.smtpFrom !== DEFAULT_SETTINGS.smtpFrom ? s.smtpFrom : env.SMTP_FROM,
    };
  }
  return {
    source: '.env',
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.SMTP_FROM,
  };
}

/** Il valore predefinito (localhost) viene salvato insieme agli altri campi: in quel caso vale il .env. */
export async function getFrontendUrl(): Promise<string> {
  const { frontendUrl } = await getSettings();
  const url = /^https?:\/\/(localhost|127\.)/.test(frontendUrl) || !frontendUrl ? env.FRONTEND_URL : frontendUrl;
  return url.replace(/\/+$/, '');
}

export interface InboundConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  address: string;
}

/** Casella da cui leggere le risposte ai ticket, o null se la funzione è spenta o incompleta. */
export async function getInboundConfig(): Promise<InboundConfig | null> {
  const s = await getSettings();
  if (s.imapEnabled !== 'true' || !s.imapHost || !s.imapUser || !s.imapPass) return null;
  return {
    host: s.imapHost,
    port: parseInt(s.imapPort, 10) || 993,
    user: s.imapUser,
    pass: s.imapPass,
    address: s.imapAddress || s.imapUser,
  };
}
