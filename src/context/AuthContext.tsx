
import React, { createContext, useContext, useState, useEffect } from 'react';
import axios from 'axios';
import {
  AUTH_INVALID_EVENT,
  clearStoredAuth,
  isJwtExpired,
  notifyUnauthorized,
} from '../utils/authSession';

interface User {
  id?: string;
  name?: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  instagram?: string | null;
  avatarUrl?: string | null;
  role: 'USER' | 'ADMIN';
  status: 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'BANNED';
  plan?: string;
  expiresAt?: string | null;
  hasGoogleApiKey?: boolean;
  hasTogetherApiKey?: boolean;
  hasOpenAIApiKey?: boolean;
  openaiModel?: string | null;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  login: (token: string, user: User) => void;
  logout: () => void;
  updateUser: (partial: Partial<User>) => void;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    const storedToken = localStorage.getItem('token');
    const storedUser = localStorage.getItem('user');
    
    if (storedToken && storedUser) {
      if (isJwtExpired(storedToken)) {
        clearStoredAuth();
        notifyUnauthorized('Sua sessão expirou. Faça login novamente.');
        return;
      }
      setToken(storedToken);
      setUser(JSON.parse(storedUser));
      // Set default axios header
      axios.defaults.headers.common['Authorization'] = `Bearer ${storedToken}`;
    }
  }, []);

  useEffect(() => {
    const onAuthInvalid = () => {
      setToken(null);
      setUser(null);
      clearStoredAuth();
      delete axios.defaults.headers.common['Authorization'];
    };

    window.addEventListener(AUTH_INVALID_EVENT, onAuthInvalid);
    return () => {
      window.removeEventListener(AUTH_INVALID_EVENT, onAuthInvalid);
    };
  }, []);

  const login = (newToken: string, newUser: User) => {
    clearStoredAuth();
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem('token', newToken);
    localStorage.setItem('user', JSON.stringify(newUser));
    axios.defaults.headers.common['Authorization'] = `Bearer ${newToken}`;
  };

  const logout = () => {
    setToken(null);
    setUser(null);
    clearStoredAuth();
    delete axios.defaults.headers.common['Authorization'];
  };

  const updateUser = (partial: Partial<User>) => {
    setUser((current) => {
      if (!current) return current;
      const next = { ...current, ...partial };
      localStorage.setItem('user', JSON.stringify(next));
      return next;
    });
  };

  return (
    <AuthContext.Provider value={{ user, token, login, logout, updateUser, isAuthenticated: !!token }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
