import { roundMoney } from './pos-math';

/**
 * Landed cost (tannarx with delivery costs): logistics, customs, packing paid for one
 * delivery are spread over its lines in proportion to their invoice value, and become
 * part of each unit's cost price — so the weighted cost, every sale's profit and the
 * margin are taken on what the goods really cost the store.
 *
 * Returns the unit cost of each line including its share. The last line with value
 * takes the rounding remainder, so the shares add up to `extra` exactly.
 */
export function landedUnitCosts(lines: { quantity: number; costPrice: number }[], extra: number): number[] {
  const add = Math.max(0, Number(extra) || 0);
  const values = lines.map((l) => Math.max(0, l.quantity) * Math.max(0, l.costPrice));
  const total = values.reduce((s, v) => s + v, 0);
  if (!add || total <= 0) return lines.map((l) => l.costPrice);
  const last = values.reduce((idx, v, i) => (v > 0 ? i : idx), -1);
  let given = 0;
  return lines.map((l, i) => {
    if (values[i] <= 0 || l.quantity <= 0) return l.costPrice;
    const share = i === last ? roundMoney(add - given) : roundMoney((add * values[i]) / total);
    given = roundMoney(given + share);
    return roundMoney(l.costPrice + share / l.quantity);
  });
}
