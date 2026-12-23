import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import api from '../api/client';
import { User } from '../types';
import { setLanguage, type SupportedLanguage } from '../i18n';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  /** Restituisce true se serve ancora il codice 2FA */
  login: (email: string, password: string, code?: string) => Promise<boolean>;
  logout: () => void;
  isAdmin: boolean;
  isProjectAdmin: boolean;
  isAdminOrProjectAdmin: boolean;
}

const AuthContext = createContext<AuthContextType>(null!);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (token) {
      api.get('/auth/me')
        .then((res) => {
          setUser(res.data);
          if (res.data.language) {
            setLanguage(res.data.language as SupportedLanguage);
          }
        })
        .catch(() => localStorage.removeItem('token'))
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  const login = async (email: string, password: string, code?: string) => {
    const res = await api.post('/auth/login', { email, password, code });
    if (res.data.twoFactorRequired) return true;
    localStorage.setItem('token', res.data.token);
    setUser(res.data.user);
    if (res.data.user?.language) {
      setLanguage(res.data.user.language as SupportedLanguage);
    }
    return false;
  };

  const logout = () => {
    localStorage.removeItem('token');
    setUser(null);
  };

  const isAdmin = user?.role === 'ADMIN';
  const isProjectAdmin = user?.role === 'PROJECT_ADMIN';
  const isAdminOrProjectAdmin = isAdmin || isProjectAdmin;

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, isAdmin, isProjectAdmin, isAdminOrProjectAdmin }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
