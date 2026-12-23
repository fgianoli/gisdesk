import { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

export const authInputClass = 'w-full rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-500';
export const authInputStyle = { backgroundColor: 'var(--bg-base)', border: '1px solid var(--border)', color: 'var(--text-primary)' };
export const authButtonClass = 'w-full rounded-xl px-4 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50';

/** Cornice delle pagine di recupero password. */
export default function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ backgroundColor: 'var(--bg-base)' }}>
      <div className="w-full max-w-sm rounded-2xl p-8 space-y-4"
        style={{ backgroundColor: 'var(--bg-card)', boxShadow: '0 0 0 1px var(--border), 0 8px 32px rgba(0,0,0,0.12)', color: 'var(--text-primary)' }}>
        <h1 className="text-xl font-bold">{title}</h1>
        {children}
        <Link to="/login" className="block text-center text-sm text-indigo-500 hover:text-indigo-400">{t('auth.backToLogin')}</Link>
      </div>
    </div>
  );
}
