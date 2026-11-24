import { buildReorderList } from './reorder';
import type { Product } from '../services/product.service';
import type { StockEntry } from '../services/stock.service';

const p = (id: string, quantity: number, minQuantity: number) => ({ id, name: id, quantity, minQuantity, cost: 100, unit: 'pcs' }) as unknown as Product;

describe('buildReorderList', () => {
  it('groups low products by their last supplier and suggests twice the minimum', () => {
    const entries = [
      { productId: 'a', type: 'in', supplierId: 's1', costPrice: 120 },
      { productId: 'a', type: 'in', supplierId: 's2', costPrice: 90 },
      { productId: 'b', type: 'in', supplier: 'Bozor' }
    ] as StockEntry[];
    const groups = buildReorderList([p('a', 2, 5), p('b', 0, 3), p('c', 10, 5)], entries, new Map([['s1', 'Ali']]));
    expect(groups.map((g) => g.supplierName)).toEqual(['Ali', 'Bozor']);
    expect(groups[0].lines[0].suggested).toBe(8);
    expect(groups[0].total).toBe(960);
    expect(groups[1].lines[0].suggested).toBe(6);
  });
});
