export const MIN_ENCRYPTION_PASSWORD_LENGTH = 12;

const COMMON_PASSWORDS = new Set([
  'password',
  'password123',
  'password1234',
  'passwordpassword',
  'qwertyuiop',
  'qwerty123456',
  '123456789012',
  '1234567890123',
  'letmein',
  'welcome',
  'welcome123',
  'changeme',
  'admin123456',
  'encryptionpassword',
  'storepassword',
  'viksstorereport',
  'iloveyou1234',
  'abcdefghijkl',
]);

/** Return a user-facing error if the password is too weak, otherwise null. */
export function encryptionPasswordError(value: string): string | null {
  const password = value.trim();
  if (!password) return 'Enter an encryption password.';
  if (password.length < MIN_ENCRYPTION_PASSWORD_LENGTH) {
    return `Use at least ${MIN_ENCRYPTION_PASSWORD_LENGTH} characters for your encryption password.`;
  }
  if (/^\d+$/.test(password)) {
    return 'Use words as well as numbers in your encryption password, not only digits.';
  }
  if (/^(.)\1+$/.test(password)) {
    return 'Choose a less predictable encryption password.';
  }
  const normalized = password.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (COMMON_PASSWORDS.has(normalized)) {
    return 'Choose a less common encryption password.';
  }
  if (/^(.)\1{5,}$/.test(normalized) || /^(.{1,3})\1{3,}$/.test(normalized)) {
    return 'Choose a less predictable encryption password.';
  }
  return null;
}
