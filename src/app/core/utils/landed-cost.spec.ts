import { landedUnitCosts } from './landed-cost';
import { priceMargin } from './price-margin';

describe('landedUnitCosts', () => {
  it('spreads delivery costs by line value into the unit cost', () => {
    // 10 × 80 000 and 5 × 40 000 (1 000 000 in all) + 100 000 logistics: +10% each.
    expect(landedUnitCosts([{ quantity: 10, costPrice: 80000 }, { quantity: 5, costPrice: 40000 }], 100000)).toEqual([88000, 44000]);
  });

  it('the margin is then taken on the real cost', () => {
    const [cost] = landedUnitCosts([{ quantity: 10, costPrice: 80000 }], 80000);
    expect(cost).toBe(88000);
    expect(priceMargin(cost, 100000)?.marginPercent).toBe(12);
  });

  it('no extra costs: invoice prices stay', () => {
    expect(landedUnitCosts([{ quantity: 3, costPrice: 1000 }], 0)).toEqual([1000]);
  });
});
