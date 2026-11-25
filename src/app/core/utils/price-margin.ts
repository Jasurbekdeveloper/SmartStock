/**
 * Profit per unit between the cost price and the selling price (product forms).
 *
 *   Ustama (markup)  = (sotish − tannarx) / tannarx × 100
 *   Marja  (margin)  = (sotish − tannarx) / sotish  × 100
 *
 * With VAT (QQS) inside the shelf price, the store keeps only the price without VAT —
 * the VAT goes to the budget. Both figures are then taken on the price WITHOUT VAT,
 * exactly as every sale's profit is booked (pos-math: profit = net − cost). Otherwise
 * the product card would promise 20% while the P&L shows 10.4%.
 */
export interface PriceMargin {
  /** Per unit, in so'm, after VAT. */
  profit: number;
  /** Markup on cost, % (null when there is no cost to compare against). */
  percent: number | null;
  /** Margin: profit as a share of the selling price without VAT (10% markup = 9.1% margin). */
  marginPercent?: number;
  /** Selling price without VAT the figures were taken on. */
  netPrice?: number;
  belowCost: boolean;
}

export interface MarginVat {
  /** Fraction, 0.12 for 12%. */
  vatRate: number;
  pricesIncludeVat: boolean;
}

const pct = (n: number) => Math.round(n * 1000) / 10;

export function priceMargin(cost: number | null | undefined, price: number | null | undefined, vat?: MarginVat): PriceMargin | null {
  const c = Number(cost);
  const p = Number(price);
  if (!Number.isFinite(c) || !Number.isFinite(p) || c <= 0 || p <= 0) return null;
  // VAT added on top at the till: the shelf price is already the store's own revenue.
  const rate = vat && vat.pricesIncludeVat ? Math.max(0, vat.vatRate || 0) : 0;
  const net = Math.round((p / (1 + rate)) * 100) / 100;
  const profit = Math.round((net - c) * 100) / 100;
  return {
    profit,
    percent: pct(profit / c),
    marginPercent: pct(profit / net),
    netPrice: net,
    belowCost: net < c
  };
}

/**
 * Largest discount (% of the selling price) before the sale stops covering its cost —
 * the break-even point. Equals the margin: a 20% margin product loses money from a
 * discount above 20%.
 */
export function breakEvenDiscountPercent(cost: number, price: number, vat?: MarginVat): number | null {
  return priceMargin(cost, price, vat)?.marginPercent ?? null;
}

/** Both prices have to be filled in: a product without a cost price breaks profit reports. */
export function hasValidPrices(cost: number | null | undefined, price: number | null | undefined): boolean {
  const c = Number(cost);
  const p = Number(price);
  return Number.isFinite(c) && c > 0 && Number.isFinite(p) && p > 0;
}
