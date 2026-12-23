import { FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../api/client';
import AuthCard, { authButtonClass, authInputClass, authInputStyle } from '../components/AuthCard';

export default function ForgotPassword() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/auth/forgot-password', { email });
      setSent(true);
    } catch (err: any) {
      setError(err.response?.data?.error || t('auth.genericError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title={t('auth.forgotTitle')}>
      {sent ? (
        <p className="text-sm">{t('auth.forgotSent')}</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('auth.forgotText')}</p>
          <input type="email" required autoFocus autoComplete="email" aria-label={t('auth.email')} placeholder="nome@azienda.it"
            value={email} onChange={(e) => setEmail(e.target.value)} className={authInputClass} style={authInputStyle} />
          {error && <p className="text-sm text-red-500">{error}</p>}
          <button type="submit" disabled={busy} className={authButtonClass}>{t('auth.forgotButton')}</button>
        </form>
      )}
    </AuthCard>
  );
}
