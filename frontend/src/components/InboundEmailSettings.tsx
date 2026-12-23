import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client';

export interface InboundSettings {
  imapEnabled: string;
  imapHost: string;
  imapPort: string;
  imapUser: string;
  imapPass: string;
  imapAddress: string;
}

interface InboundEmail {
  id: string;
  sender: string;
  subject: string;
  ticketId: string | null;
  status: string;
  detail: string | null;
  createdAt: string;
}

interface Props {
  settings: InboundSettings;
  passwordSet: boolean;
  onChange: (key: keyof InboundSettings, value: string) => void;
}

const inputClass = 'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500 focus:outline-none';
const labelClass = 'block text-sm font-medium text-gray-700 mb-1';

/** Casella da cui GISdesk legge le risposte ai ticket. Il salvataggio è quello della pagina Impostazioni. */
export default function InboundEmailSettings({ settings, passwordSet, onChange }: Props) {
  const [message, setMessage] = useState('');
  const [testing, setTesting] = useState(false);
  const [log, setLog] = useState<InboundEmail[]>([]);

  const loadLog = useCallback(() => {
    api.get<InboundEmail[]>('/settings/inbound').then((r) => setLog(r.data)).catch(() => {});
  }, []);
  useEffect(loadLog, [loadLog]);

  const test = async () => {
    setTesting(true);
    setMessage('');
    try {
      const res = await api.post('/settings/test-imap');
      setMessage(res.data.message);
      loadLog();
    } catch (err: any) {
      setMessage(err.response?.data?.error || 'Accesso non riuscito');
    } finally {
      setTesting(false);
    }
  };

  const field = (key: keyof InboundSettings, label: string, placeholder: string, type = 'text') => (
    <div>
      <label htmlFor={key} className={labelClass}>{label}</label>
      <input id={key} type={type} value={settings[key]} placeholder={placeholder} autoComplete="off"
        onChange={(e) => onChange(key, e.target.value)} className={inputClass} />
    </div>
  );

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-4">
      <h2 className="text-base font-semibold text-gray-800">Risposte via email</h2>
      <p className="text-sm text-gray-500">
        Chi riceve un'email su un ticket può rispondere direttamente: testo e foto finiscono nel ticket. Meglio una casella
        dedicata, per esempio ticket@tuodominio.it. Viene letta ogni minuto.
      </p>
      <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
        <input type="checkbox" checked={settings.imapEnabled === 'true'} onChange={(e) => onChange('imapEnabled', String(e.target.checked))} />
        Attiva
      </label>
      {settings.imapEnabled === 'true' && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {field('imapHost', 'Server IMAP', 'imap.example.com')}
            {field('imapPort', 'Porta', '993', 'number')}
            {field('imapUser', 'Utente', 'ticket@example.com')}
            {field('imapPass', 'Password', passwordSet ? 'Impostata: lascia vuoto per non cambiarla' : '', 'password')}
            {field('imapAddress', 'Indirizzo a cui rispondere (se diverso dall\'utente)', 'ticket@example.com', 'email')}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <button type="button" onClick={test} disabled={testing}
              className="border border-emerald-600 text-emerald-700 hover:bg-emerald-50 px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-50">
              {testing ? 'Prova in corso...' : 'Prova accesso'}
            </button>
            <span className="text-xs text-gray-500">Salva le impostazioni prima di provare.</span>
          </div>
          {message && <p className="text-sm text-gray-700">{message}</p>}
        </>
      )}
      {log.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-gray-700 mb-2">Ultime risposte ricevute</h3>
          <ul className="divide-y border rounded-lg text-sm">
            {log.map((mail) => (
              <li key={mail.id} className="px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-gray-900">{mail.subject || '(senza oggetto)'}</span>
                  <span className={`text-xs flex-shrink-0 ${mail.status === 'ACCEPTED' ? 'text-green-700' : 'text-red-600'}`}>
                    {mail.status === 'ACCEPTED' ? 'Aggiunta' : 'Non aggiunta'}
                  </span>
                </div>
                <p className="text-xs text-gray-500 break-words">
                  {mail.sender} · {new Date(mail.createdAt).toLocaleString('it-IT')}
                  {mail.detail && ` · ${mail.detail}`}
                  {mail.ticketId && <> · <Link to={`/tickets/${mail.ticketId}`} className="text-blue-600">Apri ticket</Link></>}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
