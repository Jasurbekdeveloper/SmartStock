import { Injectable } from '@angular/core';
import { NativeDateAdapter } from '@angular/material/core';

/**
 * Datepickers everywhere show and accept dd.mm.yyyy (the way dates are written in
 * Uzbekistan), not the US mm/dd/yyyy of the default `en-US` locale. Also accepts
 * "/" or "-" between the parts and a 2-digit year.
 */
@Injectable()
export class DotDateAdapter extends NativeDateAdapter {
  override getFirstDayOfWeek(): number {
    return 1;
  }

  override format(date: Date, displayFormat: object): string {
    if (!this.isValid(date)) return '';
    const opts = displayFormat as Intl.DateTimeFormatOptions;
    // Calendar header ("NOV 2026") and similar keep the locale format; only the input is dotted.
    if (opts && (opts.month === 'long' || opts.month === 'short') && !opts.day) return super.format(date, displayFormat);
    if (opts && opts.day && (opts.month === 'long' || opts.month === 'short')) return super.format(date, displayFormat);
    return formatDotDate(date);
  }

  override parse(value: unknown, parseFormat?: unknown): Date | null {
    if (typeof value === 'string') {
      const parsed = parseDotDate(value);
      if (parsed !== undefined) return parsed;
    }
    return super.parse(value, parseFormat);
  }
}

export function formatDotDate(date: Date): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${date.getFullYear()}`;
}

/** "24.11.2026" / "24/11/26" / "24-11-2026" → Date; `null` for an invalid day; `undefined` when not this shape. */
export function parseDotDate(value: string): Date | null | undefined {
  const m = value.trim().match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (!m) return value.trim() ? undefined : null;
  const day = +m[1];
  const month = +m[2] - 1;
  const year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  const date = new Date(year, month, day);
  return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day ? date : null;
}
