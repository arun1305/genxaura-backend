export interface JwtPayload {
  sub: string;
  email?: string;
  phone?: string;
  /** Unique token id — makes every issued token distinct (needed for refresh rotation). */
  jti?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthUserSummary {
  id: string;
  email: string | null;
  phone: string | null;
  isAdmin: boolean;
  isOnboarded: boolean;
}

export interface AuthResult {
  tokens: AuthTokens;
  isNew: boolean;
  user: AuthUserSummary;
}
