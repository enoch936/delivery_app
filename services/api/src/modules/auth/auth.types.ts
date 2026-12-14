export type UserRole = "customer" | "courier" | "merchant_staff" | "admin" | "support" | "operations" | "finance" | "business_admin";

export type AuthenticatedUser = Readonly<{
  id: string;
  phoneE164: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  accountStatus: string;
  roles: readonly UserRole[];
}>;

export type AuthSession = Readonly<{
  id: string;
  user: AuthenticatedUser;
  expiresAt: Date;
}>;

export type AuthChallenge = Readonly<{
  id: string;
  phoneE164: string;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  consumedAt: Date | null;
}>;

export type VerifyChallengeResult =
  | Readonly<{ status: "verified"; session: AuthSession }>
  | Readonly<{ status: "invalid" | "expired" | "locked" | "consumed" | "suspended" }>;

export type VerifyPhoneChangeResult =
  | Readonly<{ status: "verified"; phoneE164: string }>
  | Readonly<{ status: "invalid" | "expired" | "locked" | "consumed" | "conflict" }>;

export interface IdentityRepository {
  countOtpRequestsSince(phoneE164: string, since: Date): Promise<number>;
  createChallenge(challenge: AuthChallenge & Readonly<{ provider: string; requestId: string | null; ipHash: string | null }>): Promise<void>;
  isPhoneInUse(phoneE164: string, excludeUserId: string): Promise<boolean>;
  createPhoneChangeChallenge(input: Readonly<{
    id: string;
    userId: string;
    phoneE164: string;
    codeHash: string;
    provider: string;
    expiresAt: Date;
    requestId: string | null;
    ipHash: string | null;
  }>): Promise<void>;
  verifyPhoneChange(input: Readonly<{
    challengeId: string;
    userId: string;
    phoneE164: string;
    codeHash: string;
    currentSessionId: string | null;
    requestId: string | null;
    ipHash: string | null;
  }>): Promise<VerifyPhoneChangeResult>;
  verifyChallengeAndCreateSession(input: Readonly<{
    challengeId: string;
    phoneE164: string;
    codeHash: string;
    tokenHash: string;
    refreshTokenHash: string;
    expiresAt: Date;
    refreshExpiresAt: Date;
    userAgent: string | null;
    ipHash: string | null;
    requestId: string | null;
  }>): Promise<VerifyChallengeResult>;
  findSessionByTokenHash(tokenHash: string): Promise<AuthSession | null>;
  revokeSessionByTokenHash(tokenHash: string, requestId: string | null): Promise<void>;
  refreshSession(input: Readonly<{
    refreshTokenHash: string;
    newAccessTokenHash: string;
    newRefreshTokenHash: string;
    accessExpiresAt: Date;
    refreshExpiresAt: Date;
    userAgent: string | null;
    ipHash: string | null;
    requestId: string | null;
  }>): Promise<AuthSession | null>;
  revokeRefreshTokenHash(refreshTokenHash: string, requestId: string | null): Promise<void>;
}

export interface OtpProvider {
  readonly name: string;
  deliver(input: Readonly<{ phoneE164: string; code: string; expiresAt: Date }>): Promise<void>;
}

export const IDENTITY_REPOSITORY = Symbol("IDENTITY_REPOSITORY");
export const OTP_PROVIDER = Symbol("OTP_PROVIDER");
export const RUNTIME_CONFIG = Symbol("RUNTIME_CONFIG");

