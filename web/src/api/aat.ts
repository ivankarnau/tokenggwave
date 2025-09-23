import axios from 'axios';

export interface AdminCredentials {
  username: string;
  password: string;
}

export interface ChallengeResponse {
  id: string;
  challenge_id: number;
  ttl: number;
}

export interface VerifyResponse {
  ok: boolean;
  userId?: string;
  err?: string;
}

export interface SessionResponse {
  ok: boolean;
  userId?: string;
  expiresAt?: number;
}

export interface AdminUser {
  userId: string;
  displayName?: string;
  kid: number;
  scopeId: number;
  scopeType: number;
  seedB64: string;
  provisioningCode: string;
}

export interface UsersListResponse {
  users: AdminUser[];
}

export class AdminRequestError extends Error {
  status?: number;

  constructor(message: string, status?: number, cause?: unknown) {
    super(message, cause ? { cause } : undefined);
    this.name = 'AdminRequestError';
    this.status = status;
  }
}

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000',
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

type NodeBufferLike = {
  from(input: string, encoding?: string): { toString(encoding: string): string };
};

const base64Encode = (value: string): string => {
  if (typeof window !== 'undefined' && typeof window.btoa === 'function') {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    bytes.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    return window.btoa(binary);
  }

  const nodeBuffer = (globalThis as typeof globalThis & { Buffer?: NodeBufferLike }).Buffer;
  if (nodeBuffer) {
    return nodeBuffer.from(value, 'utf-8').toString('base64');
  }

  throw new Error('Base64 encoder is not available in the current environment.');
};

const buildAdminAuthHeader = (credentials: AdminCredentials) =>
  `Basic ${base64Encode(`${credentials.username}:${credentials.password}`)}`;

export const requestChallenge = async (): Promise<ChallengeResponse> => {
  const { data } = await api.post<ChallengeResponse>('/aat/challenge');
  return data;
};

export const verifyToken = async (
  token_b64: string,
  challenge_ref: string,
): Promise<VerifyResponse> => {
  const { data } = await api.post<VerifyResponse>('/aat/verify', {
    token_b64,
    challenge_ref,
  });
  return data;
};

export const getSession = async (): Promise<SessionResponse> => {
  const { data } = await api.get<SessionResponse>('/aat/session');
  return data;
};

export const logout = async (): Promise<void> => {
  await api.post('/aat/logout');
};

export const listUsers = async (auth: AdminCredentials): Promise<UsersListResponse> => {
  try {
    const { data } = await api.get<UsersListResponse>('/admin/users', {
      headers: { Authorization: buildAdminAuthHeader(auth) },
    });
    return data;
  } catch (err) {
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      if (status === 401 || status === 403) {
        throw new AdminRequestError('Доступ запрещен.', status, err);
      }
      throw new AdminRequestError('Не удалось загрузить список пользователей.', status, err);
    }
    throw new AdminRequestError('Не удалось загрузить список пользователей.', undefined, err);
  }
};

export const createUser = async (payload: {
  userId: string;
  displayName?: string;
}, auth: AdminCredentials): Promise<AdminUser> => {
  try {
    const { data } = await api.post<{ ok: boolean; user: AdminUser }>('/admin/users', payload, {
      headers: { Authorization: buildAdminAuthHeader(auth) },
    });
    if (!data.ok) {
      throw new AdminRequestError('Не удалось создать пользователя.', 500);
    }
    return data.user;
  } catch (err) {
    if (axios.isAxiosError(err)) {
      if (err.response?.status === 409) {
        throw new AdminRequestError('Пользователь с таким userId уже существует.', 409, err);
      }
      if (err.response?.status === 400) {
        throw new AdminRequestError('Проверьте корректность введенных данных.', 400, err);
      }
      if (err.response?.status === 401 || err.response?.status === 403) {
        throw new AdminRequestError('Доступ запрещен.', err.response.status, err);
      }
    }
    throw new AdminRequestError('Не удалось создать пользователя. Попробуйте позже.', undefined, err);
  }
};
