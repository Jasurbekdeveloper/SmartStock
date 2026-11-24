import type { Product } from '../services/product.service';
import type { StockEntry } from '../services/stock.service';

export interface ReorderLine {
  product: Product;
  /** Bring stock up to twice the minimum (at least one unit). */
  suggested: number;
  lastCost: number;
}

export interface ReorderGroup {
  /** Supplier id, or '' for products never received from a known supplier. */
  supplierId: string;
  supplierName: string;
  lines: ReorderLine[];
  total: number;
}

/**
 * Low-stock products grouped by the supplier they were last received from, with a
 * suggested order quantity — the list to phone or send each supplier.
 * `entries` must be newest first (as StockService.getStockEntries returns them).
 */
export function buildReorderList(products: Product[], entries: StockEntry[], supplierNames: Map<string, string>): ReorderGroup[] {
  const last = new Map<string, StockEntry>();
  for (const e of entries) {
    if (e.type === 'in' && !last.has(e.productId)) last.set(e.productId, e);
  }
  const groups = new Map<string, ReorderGroup>();
  for (const p of products) {
    if (!p.minQuantity || p.quantity > p.minQuantity) continue;
    const entry = last.get(p.id);
    const supplierId = entry?.supplierId ?? '';
    const supplierName = (supplierId && supplierNames.get(supplierId)) || entry?.supplier || '';
    const key = supplierId || (supplierName ? `name:${supplierName}` : '');
    const suggested = Math.max(1, Math.ceil(p.minQuantity * 2 - Math.max(0, p.quantity)));
    const lastCost = entry?.costPrice ?? p.cost ?? 0;
    const group = groups.get(key) ?? { supplierId, supplierName, lines: [], total: 0 };
    group.lines.push({ product: p, suggested, lastCost });
    group.total += suggested * lastCost;
    groups.set(key, group);
  }
  for (const g of groups.values()) g.lines.sort((a, b) => a.product.name.localeCompare(b.product.name));
  // Known suppliers first (biggest order first), "unknown supplier" last.
  return [...groups.values()].sort((a, b) => Number(!a.supplierName) - Number(!b.supplierName) || b.total - a.total);
}

/** Plain text of one supplier's order, to paste into Telegram or SMS. */
export function reorderText(group: ReorderGroup, unitLabel: (unit: string) => string): string {
  return group.lines.map((l, i) => `${i + 1}. ${l.product.name} — ${l.suggested} ${unitLabel(l.product.unit)}`).join('\n');
}
