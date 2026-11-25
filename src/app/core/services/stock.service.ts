import { landedUnitCosts } from '../utils/landed-cost';
import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom, from } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { ShiftService } from './shift.service';
import {
  collection,
  doc,
  increment,
  orderBy,
  query,
  serverTimestamp,
  where,
  WriteBatch,
  writeBatch
} from 'firebase/firestore';
import { FIRESTORE } from '../firebase/firebase.providers';
import { fromCollectionQuery } from '../firebase/firestore.utils';
import { AuditLogService } from './audit-log.service';
import { roundMoney } from '../utils/pos-math';
import { AuthService } from './auth.service';
import { requireTenantId, tenantQuery, withTenant } from './tenant-data';
import { BatchService } from './batch.service';
import { SupplierPaymentMethod, SupplierService } from './supplier.service';
import { commitOrQueue, stripUndefined } from './sales.service';
import { StockBatch, sortFefo } from '../utils/batches';

export type StockMovementType = 'in' | 'out' | 'adjustment';

export interface StockEntry {
  id: string;
  productId: string;
  type: StockMovementType;
  quantity: number;
  previousQuantity: number;
  newQuantity: number;
  reason?: string;
  /** Batch this movement created (stock in) or reduced (write-off). */
  batchId?: string;
  /** Free-text supplier name, kept for backward compatibility with older entries
   *  and for one-off suppliers that never get added to the catalog. When
   *  `supplierId` is set, this is a denormalized copy of that supplier's name
   *  so existing rendering code (which only reads `supplier`) keeps working. */
  supplier?: string;
  /** Links this entry to a `suppliers/{id}` catalog document, when the stock-in
   *  was recorded against a known supplier rather than typed in manually. */
  supplierId?: string;
  costPrice?: number;
  /** Unit cost with this delivery's logistics/customs/packing share (when there was any). */
  landedCost?: number;
  totalCost?: number;
  /** Cost of goods lost by this movement (write-off, inventory shortage; negative for a
   *  surplus) — counted in profit & loss. Absent on movements that are no loss. */
  lossValue?: number;
  /** Supplier's invoice (nakladnoy) number of a delivery. */
  invoiceNo?: string;
  notes?: string;
  createdAt?: Date;
}

/** One line of a delivery received from a supplier. */
export interface ReceiveLine {
  productId: string;
  quantity: number;
  /** Stock and cost before this delivery (weighted average cost). */
  currentQuantity: number;
  currentCost: number;
  costPrice: number;
  sellingPrice: number;
  batch?: { expiryDate: Date; manufactureDate?: Date | null; batchNo?: string | null };
}

export interface ReceiveGoodsInput {
  lines: ReceiveLine[];
  supplierId?: string;
  supplierName: string;
  invoiceNo?: string;
  /** Paid on delivery; the rest becomes debt to the supplier (needs `supplierId`). */
  paidNow: number;
  method?: SupplierPaymentMethod;
  /** Cash paid from the current user's open till. */
  drawerShiftId?: string;
  dueDate?: Date | null;
  note?: string;
  /** Logistics, customs, packing for this delivery (not owed to the supplier): spread
   *  over the lines by value and added to their cost price — see landedUnitCosts. */
  extraCosts?: number;
}

/** Most lines one delivery may have: ≤ 3 writes per line, Firestore allows 500 per commit. */
export const MAX_RECEIVE_LINES = 150;

export interface StockInInput {
  productId: string;
  quantity: number;
  currentQuantity: number;
  supplier: string;
  supplierId?: string;
  costPrice: number;
  /** Product's cost before this delivery — for the weighted average. */
  currentCost?: number;
  sellingPrice: number;
  /** Dates of this delivery — required for products with expiry tracking. */
  batch?: { expiryDate: Date; manufactureDate?: Date | null; batchNo?: string | null };
}

export interface StockOutInput {
  productId: string;
  quantity: number;
  currentQuantity: number;
  reason: string;
  notes?: string;
  /** Product cost per unit — what the store loses on a write-off. */
  unitCost?: number;
}

/** Stock-out reasons that are not a loss: the goods (or their money) come back. */
export const NON_LOSS_OUT_REASONS: readonly string[] = ['returned', 'supplierReturn'];

export interface StockAdjustmentInput {
  productId: string;
  countedQuantity: number;
  currentQuantity: number;
  notes?: string;
  /** Product cost per unit, to value a shortage (or surplus) in profit & loss. */
  unitCost?: number;
  /**
   * 'count' (default): an inventory count — the shelf holds exactly `countedQuantity`.
   * 'delta': a correction of what the form showed (`currentQuantity` → `countedQuantity`),
   * applied as a difference so sales made meanwhile are not overwritten.
   */
  mode?: 'count' | 'delta';
}

@Injectable({
  providedIn: 'root'
})
export class StockService {
  private firestore = inject(FIRESTORE);
  private authService = inject(AuthService);
  private auditLogService = inject(AuditLogService);
  private batchService = inject(BatchService);
  private supplierService = inject(SupplierService);
  private shiftService = inject(ShiftService);

  getStockEntries(): Observable<StockEntry[]> {
    const entriesQuery = tenantQuery(this.firestore, 'stockEntries', requireTenantId(this.authService), orderBy('createdAt', 'desc'));
    return fromCollectionQuery<StockEntry>(entriesQuery);
  }

  /** Movements in a period (profit & loss: write-offs and inventory shortages). */
  getStockEntriesInRange(fromDate: Date, toDate: Date): Observable<StockEntry[]> {
    const entriesQuery = tenantQuery(
      this.firestore, 'stockEntries', requireTenantId(this.authService),
      where('createdAt', '>=', fromDate), where('createdAt', '<=', toDate), orderBy('createdAt', 'desc')
    );
    return fromCollectionQuery<StockEntry>(entriesQuery);
  }

  getStockByProductId(productId: string): Observable<StockEntry[]> {
    const entriesQuery = query(
      collection(this.firestore, 'stockEntries'),
      where('tenantId', '==', requireTenantId(this.authService)),
      where('productId', '==', productId),
      orderBy('createdAt', 'desc')
    );
    return fromCollectionQuery<StockEntry>(entriesQuery);
  }

  getStockEntriesBySupplierId(supplierId: string): Observable<StockEntry[]> {
    const entriesQuery = query(
      collection(this.firestore, 'stockEntries'),
      where('tenantId', '==', requireTenantId(this.authService)),
      where('supplierId', '==', supplierId),
      orderBy('createdAt', 'desc')
    );
    return fromCollectionQuery<StockEntry>(entriesQuery);
  }

  /**
   * Weighted average cost (AVCO): the product's cost becomes the average of what's
   * already on the shelf and what just arrived, so profit on old stock isn't
   * restated at the newest purchase price.
   */
  static averageCost(currentQty: number, currentCost: number, inQty: number, inCost: number): number {
    const onHand = Math.max(0, currentQty);
    const total = onHand + inQty;
    if (total <= 0) return inCost;
    return roundMoney((onHand * (currentCost || 0) + inQty * inCost) / total);
  }

  stockIn(input: StockInInput): Observable<void> {
    const newQuantity = input.currentQuantity + input.quantity;
    const cost = StockService.averageCost(input.currentQuantity, input.currentCost ?? input.costPrice, input.quantity, input.costPrice);
    return this.recordMovement(
      {
        productId: input.productId,
        type: 'in',
        quantity: input.quantity,
        previousQuantity: input.currentQuantity,
        newQuantity,
        supplier: input.supplier,
        supplierId: input.supplierId,
        costPrice: input.costPrice,
        totalCost: input.quantity * input.costPrice
      },
      // Restocking is when cost/selling prices actually change in this business,
      // so keep the product record in sync instead of only logging it here.
      { cost, price: input.sellingPrice },
      input.batch
        ? (wb) =>
            this.batchService.addToWrite(wb, input.productId, {
              ...input.batch!,
              quantity: input.quantity,
              costPrice: input.costPrice,
              supplierId: input.supplierId ?? null
            })
        : undefined
    );
  }

  stockOut(input: StockOutInput): Observable<void> {
    const newQuantity = input.currentQuantity - input.quantity;
    const isLoss = !NON_LOSS_OUT_REASONS.includes(input.reason) && (input.unitCost ?? 0) > 0;
    return this.recordMovement({
      productId: input.productId,
      type: 'out',
      quantity: input.quantity,
      previousQuantity: input.currentQuantity,
      newQuantity,
      reason: input.reason,
      notes: input.notes,
      ...(input.unitCost ? { costPrice: input.unitCost } : {}),
      ...(isLoss ? { lossValue: roundMoney(input.quantity * input.unitCost!) } : {})
    });
  }

  /**
   * Inventory count or correction. When the shelf holds less than the dated batches
   * say, the shortfall is taken off the batches that expire first, so the expiry
   * page and the POS stop counting goods that are no longer there.
   */
  adjustStock(input: StockAdjustmentInput): Observable<void> {
    return from(this.adjustStockAsync(input));
  }

  private async adjustStockAsync(input: StockAdjustmentInput): Promise<void> {
    let batches: StockBatch[] = [];
    try {
      batches = await firstValueFrom(this.batchService.getBatchesForProduct(input.productId));
    } catch {
      batches = [];
    }
    const delta = roundQty(input.countedQuantity - input.currentQuantity);
    const batched = roundQty(batches.reduce((s, b) => s + Math.max(0, b.quantity), 0));
    const newTotal = input.mode === 'delta' ? null : input.countedQuantity;
    // Units the batches must lose so they never hold more than the shelf.
    const target = newTotal ?? Math.max(0, input.currentQuantity + delta);
    let excess = roundQty(batched - target);

    await firstValueFrom(
      this.recordMovement(
        {
          productId: input.productId,
          type: 'adjustment',
          quantity: input.countedQuantity,
          previousQuantity: input.currentQuantity,
          newQuantity: input.countedQuantity,
          notes: input.notes,
          // Shortage found by the count is a loss; a surplus gives some of it back.
          ...(input.unitCost && delta !== 0 ? { costPrice: input.unitCost, lossValue: roundMoney(-delta * input.unitCost) } : {})
        },
        input.mode === 'delta' ? { quantity: increment(delta) } : undefined,
        (wb) => {
          for (const b of sortFefo(batches)) {
            if (excess <= 0) break;
            const take = roundQty(Math.min(b.quantity, excess));
            wb.update(doc(this.firestore, 'stockBatches', b.id), { quantity: increment(-take), updatedAt: serverTimestamp() });
            excess = roundQty(excess - take);
          }
        }
      )
    );
  }

  /**
   * A delivery (nakladnoy) with many lines, in ONE atomic write: every product's stock
   * and weighted cost, a stock entry per line, dated batches for tracked goods, the
   * purchase on the supplier's account (the unpaid part raises what the store owes),
   * and — when paid in cash from the till — the drawer's cash-out.
   */
  receiveGoods(input: ReceiveGoodsInput): Observable<void> {
    const tenantId = requireTenantId(this.authService);
    const user = this.authService.getCurrentUser();
    const wb = writeBatch(this.firestore);
    let total = 0;
    // Unit cost including this delivery's logistics/customs/packing share.
    const landed = landedUnitCosts(input.lines, input.extraCosts ?? 0);

    for (const [index, line] of input.lines.entries()) {
      // What the supplier is owed stays the invoice price; the stock is valued at landed cost.
      const lineTotal = roundMoney(line.quantity * line.costPrice);
      total += lineTotal;
      const unitCost = landed[index];
      const batchId = line.batch
        ? this.batchService.addToWrite(wb, line.productId, {
            ...line.batch,
            quantity: line.quantity,
            costPrice: unitCost,
            supplierId: input.supplierId ?? null
          })
        : undefined;
      wb.set(
        doc(collection(this.firestore, 'stockEntries')),
        withTenant(
          stripUndefined({
            productId: line.productId,
            type: 'in',
            quantity: line.quantity,
            previousQuantity: line.currentQuantity,
            newQuantity: roundQty(line.currentQuantity + line.quantity),
            supplier: input.supplierName,
            supplierId: input.supplierId,
            // Invoice price and total as the supplier billed them (supplier reports)…
            costPrice: line.costPrice,
            totalCost: lineTotal,
            // …and the unit cost with delivery costs, which the stock is valued at.
            landedCost: unitCost !== line.costPrice ? unitCost : undefined,
            invoiceNo: input.invoiceNo?.trim() || undefined,
            batchId,
            createdAt: serverTimestamp()
          }),
          tenantId
        )
      );
      wb.update(doc(this.firestore, 'products', line.productId), {
        quantity: increment(line.quantity),
        cost: StockService.averageCost(line.currentQuantity, line.currentCost || unitCost, line.quantity, unitCost),
        price: line.sellingPrice,
        updatedAt: serverTimestamp()
      });
    }
    total = roundMoney(total);
    const paidNow = roundMoney(Math.min(Math.max(0, input.paidNow), total));
    this.auditLogService.logInBatch(wb, {
      action: 'stock_receive',
      entityType: 'supplier',
      entityId: input.supplierId ?? 'none',
      entityName: input.supplierName || undefined,
      after: stripUndefined({ lines: input.lines.length, total, paidNow, extraCosts: input.extraCosts || undefined, invoiceNo: input.invoiceNo?.trim() || undefined })
    });

    if (input.supplierId) {
      this.supplierService.addPurchaseToWrite(wb, {
        supplierId: input.supplierId,
        total,
        paidNow,
        method: input.method,
        invoiceNo: input.invoiceNo,
        dueDate: input.dueDate,
        itemsCount: input.lines.length,
        shiftId: input.method === 'cash' && paidNow > 0 ? input.drawerShiftId : undefined,
        note: input.note
      });
    }
    if (input.method === 'cash' && paidNow > 0 && input.drawerShiftId) {
      wb.set(
        doc(collection(this.firestore, 'cashMovements')),
        withTenant(
          stripUndefined({
            shiftId: input.drawerShiftId,
            type: 'out',
            amount: paidNow,
            reason: 'supplierPayment',
            note: [input.supplierName, input.invoiceNo ? '#' + input.invoiceNo : ''].filter(Boolean).join(' '),
            cashierId: user?.uid ?? '',
            cashierName: user?.displayName ?? '',
            createdAt: serverTimestamp()
          }),
          tenantId
        )
      );
    }
    const check =
      input.method === 'cash' && paidNow > 0 && input.drawerShiftId ? this.shiftService.ensureCash(input.drawerShiftId, paidNow) : Promise.resolve();
    return from(check).pipe(switchMap(() => from(commitOrQueue(wb))));
  }

  private recordMovement(
    entry: Omit<StockEntry, 'id' | 'createdAt'>,
    productUpdates?: Record<string, unknown>,
    /** Extra writes in the same batch; may return the id of a created stock batch. */
    extra?: (wb: WriteBatch) => string | void
  ): Observable<void> {
    const batch = writeBatch(this.firestore);
    const entryRef = doc(collection(this.firestore, 'stockEntries'));
    const batchId = extra?.(batch);
    if (batchId) entry = { ...entry, batchId };

    const data: Record<string, unknown> = withTenant({ ...entry, createdAt: serverTimestamp() }, requireTenantId(this.authService));
    for (const key of Object.keys(data)) {
      if (data[key] === undefined) delete data[key];
    }

    batch.set(entryRef, data);
    // In/out move stock by a delta (increment), so a POS sale committed between
    // reading the product and saving this movement isn't overwritten. Only an
    // inventory count sets an absolute value — that's the point of a count.
    const delta = entry.type === 'in' ? entry.quantity : -entry.quantity;
    batch.update(doc(this.firestore, 'products', entry.productId), {
      quantity: entry.type === 'adjustment' ? entry.newQuantity : increment(delta),
      updatedAt: serverTimestamp(),
      // May override `quantity` (an adjustment applied as a difference).
      ...productUpdates
    });

    // Every stock movement is in the audit log, in the SAME batch so it commits
    // atomically with the entry (the list shows the product's name from its id).
    this.auditLogService.logInBatch(batch, {
      action: entry.type === 'adjustment' ? 'stock_adjustment' : entry.type === 'in' ? 'stock_in' : 'stock_out',
      entityType: 'product',
      entityId: entry.productId,
      before: { quantity: entry.previousQuantity },
      after: stripUndefined({ quantity: entry.newQuantity, reason: entry.reason, lossValue: entry.lossValue })
    });

    return from(commitOrQueue(batch));
  }
}

const roundQty = (n: number) => Math.round(n * 1000) / 1000;
