/** Groups thousands with a space (1000000 -> "1 000 000"), regardless of UI language,
 * since so'm amounts should read the same way no matter which locale is selected. */
export function formatNumber(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '0';
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals
  }).format(value);
}

/** Short form for tight spots (phone KPI cards): 629 700 000 → "629,7 mln",
 *  1 250 000 000 → "1,3 mlrd". Below a million the full number is short enough. */
export function formatCompact(value: number | null | undefined): string {
  const v = Number(value) || 0;
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${formatNumber(v / 1e9, 1)} mlrd`;
  if (abs >= 1e6) return `${formatNumber(v / 1e6, 1)} mln`;
  return formatNumber(v, 0);
}
