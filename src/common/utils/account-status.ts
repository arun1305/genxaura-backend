import { ForbiddenException } from '@nestjs/common';

interface AccountState {
  isActive?: boolean;
  isBanned?: boolean;
  banExpiresAt?: Date | null;
}

/** True while a ban is in force. Temporary bans lapse automatically at `banExpiresAt`. */
export function isBanActive(user: AccountState, now = new Date()): boolean {
  if (!user.isBanned) return false;
  return !user.banExpiresAt || new Date(user.banExpiresAt) > now;
}

/** A user may use the app only if the account is active and not under an active ban. */
export function isAccountUsable(user: AccountState | null | undefined): boolean {
  return !!user && user.isActive !== false && !isBanActive(user);
}

export const ACCOUNT_SUSPENDED = 'ACCOUNT_SUSPENDED';

export function accountSuspendedException(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    message: 'Account suspended',
    error: ACCOUNT_SUSPENDED,
  });
}

/** Throws 403 ACCOUNT_SUSPENDED if the account cannot be used. */
export function assertAccountUsable(user: AccountState): void {
  if (!isAccountUsable(user)) throw accountSuspendedException();
}
