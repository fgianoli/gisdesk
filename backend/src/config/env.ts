// Valori pubblicati nel repository: con uno di questi chiunque può fabbricarsi una sessione
const PUBLIC_SECRETS = [
  'change-me',
  'change-me-in-production',
  'CHANGE_ME_LONG_RANDOM_STRING_MIN_32_CHARS',
  'CAMBIA_CON_STRINGA_LUNGA_CASUALE',
  'stringa_casuale_min_48_chars',
];

const jwtSecret = process.env.JWT_SECRET || '';
if (!jwtSecret || PUBLIC_SECRETS.includes(jwtSecret)) {
  console.error('JWT_SECRET mancante o di esempio. Generane una con: openssl rand -base64 48');
  process.exit(1);
}

export const env = {
  PORT: parseInt(process.env.PORT || '4000', 10),
  JWT_SECRET: jwtSecret,
  // Proxy davanti al backend: Nginx Proxy Manager + nginx del frontend
  TRUST_PROXY_HOPS: parseInt(process.env.TRUST_PROXY_HOPS || '2', 10),
  SMTP_HOST: process.env.SMTP_HOST || '',
  SMTP_PORT: parseInt(process.env.SMTP_PORT || '587', 10),
  SMTP_USER: process.env.SMTP_USER || '',
  SMTP_PASS: process.env.SMTP_PASS || '',
  SMTP_FROM: process.env.SMTP_FROM || 'noreply@ticketing.local',
  FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:3000',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY || '',
};
