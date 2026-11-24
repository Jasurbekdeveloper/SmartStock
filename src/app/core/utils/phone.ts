/**
 * Uzbek phone numbers: typed any way ("901234567", "+998 90 123-45-67", "8 90…"),
 * shown as "+998 90 123 45 67". Foreign numbers (another country code) are kept as typed.
 */
export function formatPhone(value: string | null | undefined): string {
  const raw = (value ?? '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('998') ? digits.slice(3) : digits.length === 9 ? digits : null;
  if (!local) return raw;
  return `+998 ${local.slice(0, 2)} ${local.slice(2, 5)} ${local.slice(5, 7)} ${local.slice(7, 9)}`;
}

/** Empty, a full Uzbek number, or an international one (+ and 8–15 digits). */
export function isValidPhone(value: string | null | undefined): boolean {
  const raw = (value ?? '').trim();
  if (!raw) return true;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 9 || (digits.length === 12 && digits.startsWith('998'))) return true;
  return raw.startsWith('+') && !digits.startsWith('998') && digits.length >= 8 && digits.length <= 15;
}
