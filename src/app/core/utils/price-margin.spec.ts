import { describe, expect, it } from 'vitest';
import { breakEvenDiscountPercent, hasValidPrices, priceMargin } from './price-margin';
import { calculateCheckout, resolveDiscount } from './pos-math';

describe('priceMargin', () => {
  it('margin is on the selling price, markup on the cost (100 000 / 80 000 → 20% / 25%)', () => {
    expect(priceMargin(80000, 100000)).toEqual({ profit: 20000, percent: 25, marginPercent: 20, netPrice: 100000, belowCost: false });
  });

  it('flags a selling price below cost', () => {
    expect(priceMargin(100, 90)).toMatchObject({ profit: -10, percent: -10, marginPercent: -11.1, belowCost: true });
  });

  it('takes VAT inside the shelf price out first, like the sale does', () => {
    const vat = { vatRate: 0.12, pricesIncludeVat: true };
    const m = priceMargin(80000, 100000, vat)!;
    expect(m.netPrice).toBe(89285.71);
    expect(m.profit).toBe(9285.71);
    expect(m.marginPercent).toBe(10.4);
    expect(m.percent).toBe(11.6);
    // The card and the till book the same profit.
    const sale = calculateCheckout([{ quantity: 1, price: 100000, costPrice: 80000 }], 0, vat);
    expect(sale.profit).toBe(m.profit);
  });

  it('VAT added on top does not lower the margin', () => {
    expect(priceMargin(80000, 100000, { vatRate: 0.12, pricesIncludeVat: false })?.marginPercent).toBe(20);
  });

  it('returns null until both prices are entered', () => {
    expect(priceMargin(0, 100)).toBeNull();
    expect(priceMargin(100, null)).toBeNull();
  });
});

describe('discount vs break-even', () => {
  it('a 25% discount on a 20% margin product is a loss of 5 000, not 0', () => {
    const discount = resolveDiscount(100000, 25, 'percent');
    const sale = calculateCheckout([{ quantity: 1, price: 100000, costPrice: 80000 }], discount, { vatRate: 0, pricesIncludeVat: true });
    expect(sale.total).toBe(75000);
    expect(sale.profit).toBe(-5000);
    expect(breakEvenDiscountPercent(80000, 100000)).toBe(20);
  });
});

describe('hasValidPrices', () => {
  it('requires both prices above zero', () => {
    expect(hasValidPrices(1, 1)).toBe(true);
    expect(hasValidPrices(0, 1)).toBe(false);
  });
});
