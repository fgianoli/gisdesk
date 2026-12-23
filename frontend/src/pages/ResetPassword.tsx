import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import api from '../api/client';
import AuthCard, { authButtonClass, authInputClass, authInputStyle } from '../components/AuthCard';

export default function ResetPassword() {
  const { t } = useTranslation();
  const [token] = useState(() => window.location.hash.slice(1));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) { setError(t('auth.passwordMismatch')); return; }
    setBusy(true);
    setError('');
    try {
      await api.post('/auth/reset-password', { token, password });
      localStorage.removeItem('token');
      setDone(true);
    } catch (err: any) {
      const data = err.response?.data;
      setError(data?.details?.[0]?.message || data?.error || t('auth.genericError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title={t('auth.resetTitle')}>
      {done ? (
        <p className="text-sm">{t('auth.resetDone')}</p>
      ) : !token ? (
        <p className="text-sm">{t('auth.resetInvalid')} <Link to="/forgot-password" className="text-indigo-500">{t('auth.forgotButton')}</Link></p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <input type="password" required minLength={8} autoFocus autoComplete="new-password" aria-label={t('auth.newPassword')}
            placeholder={t('auth.newPassword')} value={password} onChange={(e) => setPassword(e.target.value)}
            className={authInputClass} style={authInputStyle} />
          <input type="password" required autoComplete="new-password" aria-label={t('auth.confirmPassword')}
            placeholder={t('auth.confirmPassword')} value={confirm} onChange={(e) => setConfirm(e.target.value)}
            className={authInputClass} style={authInputStyle} />
          {error && <p className="text-sm text-red-500">{error}</p>}
          <button type="submit" disabled={busy} className={authButtonClass}>{t('auth.resetButton')}</button>
        </form>
      )}
    </AuthCard>
  );
}
