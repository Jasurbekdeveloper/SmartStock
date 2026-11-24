import { AuditLogService } from './audit-log.service';
import { Injectable, inject } from '@angular/core';
import { Observable, from } from 'rxjs';
import {
  QueryConstraint,
  Timestamp,
  WriteBatch,
  collection,
  doc,
  endAt,
  increment,
  orderBy,
  query,
  serverTimestamp,
  startAt,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import { FIRESTORE } from '../firebase/firebase.providers';
import { fromCollectionQuery, fromDocRef } from '../firebase/firestore.utils';
import { roundMoney } from '../utils/pos-math';
import { AuthService } from './auth.service';
import { requireTenantId, tenantQuery, withTenant } from './tenant-data';
import { BatchAllocation, mergeAllocations } from '../utils/batches';

export interface SaleItem {
  productId: string;
  /** Snapshotted at sale time, so the receipt/history — and category
   * popularity ranking — stay accurate even if the product is later
   * renamed, recategorized, or deleted. */
  productName: string;
  categoryId: string;
  /** In the product's primary unit. */
  quantity: number;
  unit?: string;
  /** Per-unit price charged. */
  price: number;
  /** Set when the line was sold at the product's wholesale price. */
  priceTier?: 'wholesale';
  /** quantity * price - discount (before the cart-level discount). */
  total: number;
  /** Per-line discount, absolute currency. */
  discount?: number;
  /** What the customer actually paid for this line after every discount, VAT
   *  included — the amount a return of this line refunds (pro rata). */
  finalTotal?: number;
  /** Per-unit cost price at sale time. */
  itemCostPrice?: number;
  /** Net-of-VAT revenue minus cost for this line. Can be negative. */
  netProfit?: number;
  /** Stock batches this line was taken from (products with expiry tracking), so
   *  a return can put the goods back into the same batches. */
  batches?: BatchAllocation[];
  /** Asl belgisi (Data Matrix) codes of the units sold — one per unit, for the fiscal receipt. */
  markingCodes?: string[];
}

export type PaymentMethod = 'cash' | 'card' | 'mixed';

import type { FiscalReceipt } from './fiscal.service';
import type { FiscalLine } from '../utils/fiscal-receipt';

export interface Sale {
  id: string;
  /** Human-readable receipt number (see `generateReceiptNo`). Missing on old sales. */
  receiptNo?: string;
  items: SaleItem[];
  /** Sum of line totals (after per-line discounts, before the cart discount). */
  subtotal: number;
  /** VAT contained in (or added to) `total`. */
  tax: number;
  /** Whether `tax` was extracted from shelf prices (true) or added on top. */
  vatIncluded?: boolean;
  /** Cart-level discount. */
  discount?: number;
  total: number;
  paymentMethod: PaymentMethod;
  /** Cash tendered + card. */
  paidAmount: number;
  change: number;
  /** Cash that stayed in the drawer (tendered minus change). */
  cashAmount?: number;
  cardAmount?: number;
  /** Portion of `total` left unpaid and tracked as a debt (0 if paid in full). */
  debtAmount?: number;
  /** Required when debtAmount > 0 — who owes the remainder. */
  customerId?: string;
  cashierId?: string;
  cashierName?: string;
  notes?: string;
  createdAt: Date;
  /** Links this sale to the cashier's open shift, if one was active at checkout. */
  shiftId?: string;
  totalNetProfit?: number;
  /** Fiscal receipt from the virtual cash register (REGOS: VCR), when fiscalisation is on. */
  fiscal?: FiscalReceipt;
  /** Why a sale went without a fiscal receipt ('debt': the admin doesn't send debt sales). */
  fiscalSkipped?: string;
  /** Sum already refunded through returns (denormalized for lists). */
  refundedAmount?: number;
  /** Value of returned goods that came off this sale's debt instead of going back as money. */
  debtReturned?: number;
  /** Manager who approved a discount over the cashier's limit with their PIN. */
  discountApprovedBy?: { uid: string; name: string };
}

export interface SaleDebtInput {
  amount: number;
  /** Existing customer, OR... */
  customerId?: string;
  /** ...create this new customer as part of the same atomic write. */
  newCustomer?: { name: string; phone: string };
  /** Goods of a fiscalised debt sale, kept on the debt for the credit receipts of its repayments. */
  fiscalLines?: FiscalLine[];
}

export interface SaleReturnItem {
  productId: string;
  productName: string;
  quantity: number;
  refund: number;
  /** Batches the returned goods go back into (see restoreAllocation). */
  batches?: BatchAllocation[];
  /** Marking codes of the units given back (they return to circulation). */
  markingCodes?: string[];
}

export interface SaleReturn {
  id: string;
  saleId: string;
  receiptNo?: string;
  items: SaleReturnItem[];
  refundAmount: number;
  refundMethod: 'cash' | 'card';
  reason?: string;
  /** Picked from RETURN_REASONS (returns made before the list have only `reason`). */
  reasonCode?: string;
  shiftId?: string;
  cashierId?: string;
  cashierName?: string;
  /** Fiscal refund receipt from the virtual cash register. */
  fiscal?: FiscalReceipt;
  /** Manager who approved this return with their PIN (cashier returns). */
  approvedBy?: { uid: string; name: string };
  /** Debt of this sale that the returned goods paid off (no money changed hands for it). */
  debtId?: string;
  debtReduction?: number;
  createdAt: Date;
}

/** Cash a sale left in the drawer — falls back to the pre-split-payment fields for old sales. */
export function saleCashIn(sale: Sale): number {
  if (sale.cashAmount !== undefined) return sale.cashAmount;
  return sale.paymentMethod === 'cash' ? Math.max(0, sale.paidAmount - sale.change) : 0;
}

export function saleCardIn(sale: Sale): number {
  if (sale.cardAmount !== undefined) return sale.cardAmount;
  return sale.paymentMethod === 'card' ? Math.max(0, Math.min(sale.paidAmount, sale.total)) : 0;
}

/** Revenue net of any returns — refunded in money or taken off the debt. */
export function saleNetTotal(sale: Sale): number {
  return roundMoney(sale.total - (sale.refundedAmount ?? 0) - (sale.debtReturned ?? 0));
}

/** True when part of the sale came back through a return. */
export function saleHasReturns(sale: Sale): boolean {
  return !!sale.refundedAmount || !!sale.debtReturned;
}

/** Net profit scaled down by the refunded share — returns give back the margin too. */
export function saleNetProfit(sale: Sale): number {
  const profit = sale.totalNetProfit ?? 0;
  if (!saleHasReturns(sale) || sale.total <= 0) return profit;
  return roundMoney(profit * (saleNetTotal(sale) / sale.total));
}

/** How long to wait for the server before treating a write as queued offline. */
const OFFLINE_COMMIT_GRACE_MS = 4000;

@Injectable({
  providedIn: 'root'
})
export class SalesService {
  private firestore = inject(FIRESTORE);
  private authService = inject(AuthService);
  private auditLog = inject(AuditLogService);

  /**
   * Sales from `from` up to `to` (or now), newest first. There is deliberately no
   * "all sales" query: every page reads a bounded window so cost doesn't grow with
   * the store's history.
   *
   * The window is expressed as cursors on the createdAt ordering rather than
   * `where('createdAt', '>=', …)`: a sale made offline still has a pending server
   * timestamp, which a range filter skips until it syncs, while the ordering puts it
   * first — so offline sales keep showing up on the dashboard and in the POS.
   */
  getSalesInRange(from: Date, to?: Date | null): Observable<Sale[]> {
    const constraints: QueryConstraint[] = [...this.ownSalesOnly(), orderBy('createdAt', 'desc')];
    if (to && to.getTime() < Date.now()) {
      constraints.push(startAt(Timestamp.fromDate(to)));
    }
    constraints.push(endAt(Timestamp.fromDate(from)));
    return fromCollectionQuery<Sale>(tenantQuery(this.firestore, 'sales', requireTenantId(this.authService), ...constraints));
  }

  /** A cashier may read only their own sales (firestore.rules), so their queries must
   *  say so or Firestore rejects them. Staff see every sale. */
  ownSalesOnly(): QueryConstraint[] {
    const user = this.authService.getCurrentUser();
    return user && !this.authService.can('sales.viewAll') ? [where('cashierId', '==', user.uid)] : [];
  }

  getSaleById(id: string): Observable<Sale | undefined> {
    return fromDocRef<Sale>(doc(this.firestore, 'sales', id));
  }

  /** A customer's purchase history, newest first. NOTE: on first real use Firestore
   *  will likely throw with a console link to auto-create the required composite
   *  index (customerId ==, createdAt desc) — that link must be followed manually,
   *  it cannot be created from code. */
  getSalesByCustomerId(customerId: string): Observable<Sale[]> {
    const salesQuery = query(
      collection(this.firestore, 'sales'),
      where('tenantId', '==', requireTenantId(this.authService)),
      where('customerId', '==', customerId),
      orderBy('createdAt', 'desc')
    );
    return fromCollectionQuery<Sale>(salesQuery);
  }


  /** Single-field filter only, so no composite index is needed. */
  /** A sale saved without a fiscal receipt that was sent to the tax office later. */
  attachFiscal(saleId: string, fiscal: Sale['fiscal']): Observable<void> {
    return from(updateDoc(doc(this.firestore, 'sales', saleId), { fiscal, fiscalSkipped: null }));
  }

  getReturnsForSale(saleId: string): Observable<SaleReturn[]> {
    return fromCollectionQuery<SaleReturn>(tenantQuery(this.firestore, 'returns', requireTenantId(this.authService), where('saleId', '==', saleId)));
  }

  /** Returns since a date, newest first (stock movement journal). */
  getReturnsSince(from: Date): Observable<SaleReturn[]> {
    return fromCollectionQuery<SaleReturn>(
      tenantQuery(this.firestore, 'returns', requireTenantId(this.authService), orderBy('createdAt', 'desc'), endAt(Timestamp.fromDate(from)))
    );
  }

  getReturnsForShift(shiftId: string): Observable<SaleReturn[]> {
    return fromCollectionQuery<SaleReturn>(tenantQuery(this.firestore, 'returns', requireTenantId(this.authService), where('shiftId', '==', shiftId)));
  }

  /**
   * Creates the sale, its debt (and new customer, if any) AND the stock decrement
   * for every line in one atomic batch — a sale can never exist without its stock
   * movement, nor the other way around.
   *
   * Resolves with the new sale id. With no connection Firestore keeps the batch in
   * its local queue and only resolves `commit()` once the server acks, so after a
   * short grace period we resolve anyway: the sale is already visible from the
   * local cache and will sync when the connection returns.
   */
  createSale(sale: Omit<Sale, 'id' | 'createdAt'>, debt?: SaleDebtInput): Observable<string> {
    const batch = writeBatch(this.firestore);
    const saleRef = doc(collection(this.firestore, 'sales'));
    const tenantId = requireTenantId(this.authService);

    let customerId: string | undefined = debt?.customerId;
    if (debt && debt.amount > 0 && !customerId && debt.newCustomer) {
      const customerRef = doc(collection(this.firestore, 'customers'));
      batch.set(customerRef, stripUndefined(withTenant({ ...debt.newCustomer, createdAt: serverTimestamp() }, tenantId)));
      customerId = customerRef.id;
    }

    const saleData = stripUndefined({
      ...sale,
      tenantId,
      ...(debt && debt.amount > 0 && customerId ? { customerId, debtAmount: debt.amount } : {}),
      createdAt: serverTimestamp()
    });
    batch.set(saleRef, saleData);

    if (debt && debt.amount > 0 && customerId) {
      const debtRef = doc(collection(this.firestore, 'debts'));
      batch.set(debtRef, stripUndefined({
        customerId,
        tenantId,
        saleId: saleRef.id,
        items: sale.items.map(({ productId, productName, quantity, price, total }) => ({
          productId,
          productName,
          quantity,
          price,
          total
        })),
        totalAmount: debt.amount,
        paidAmount: 0,
        remainingAmount: debt.amount,
        ...(sale.fiscal && debt.fiscalLines?.length
          ? { fiscalCredit: { saleReceiptId: sale.fiscal.id, lines: debt.fiscalLines.map(({ markingCodes: _codes, ...l }) => l) } }
          : {}),
        createdAt: serverTimestamp()
      }));
    }

    // Every sale is in the audit log (who, what, discount), in the same atomic write.
    const lineDiscount = sale.items.reduce((s, i) => s + (i.discount ?? 0), 0);
    this.auditLog.logInBatch(batch, {
      action: 'sale_created',
      entityType: 'sale',
      entityId: saleRef.id,
      entityName: sale.receiptNo ? `№ ${sale.receiptNo}` : undefined,
      after: stripUndefined({
        total: sale.total,
        discount: roundMoney(lineDiscount + (sale.discount ?? 0)) || undefined,
        items: sale.items.length,
        paymentMethod: sale.paymentMethod,
        debt: debt?.amount || undefined,
        discountApprovedBy: sale.discountApprovedBy?.name
      })
    });

    this.adjustStockInBatch(
      batch,
      sale.items.map((item) => ({ productId: item.productId, delta: -item.quantity }))
    );
    this.adjustBatchesInBatch(batch, sale.items.map((item) => item.batches), -1);

    return from(this.commit(batch).then(() => saleRef.id));
  }

  /**
   * Records a (partial) return: puts the goods back on stock, logs the refund
   * against the cashier's current shift (so the Z-report nets it out of cash),
   * and bumps the sale's denormalized `refundedAmount` — all in one batch.
   * On a debt sale the goods first come off the debt (`debtReduction`): the debt's
   * total and remaining amounts drop by it, and the sale's `debtReturned` grows.
   */
  createReturn(ret: Omit<SaleReturn, 'id' | 'createdAt'>): Observable<string> {
    const batch = writeBatch(this.firestore);
    const returnRef = doc(collection(this.firestore, 'returns'));
    const tenantId = requireTenantId(this.authService);
    const debtReduction = ret.debtId && ret.debtReduction && ret.debtReduction > 0 ? ret.debtReduction : 0;
    const record = debtReduction ? ret : { ...ret, debtId: undefined, debtReduction: undefined };

    batch.set(returnRef, stripUndefined({ ...record, tenantId, createdAt: serverTimestamp() }));
    this.auditLog.logInBatch(batch, {
      action: 'sale_returned',
      entityType: 'sale',
      entityId: ret.saleId,
      entityName: ret.receiptNo ? `№ ${ret.receiptNo}` : undefined,
      after: stripUndefined({
        refund: ret.refundAmount,
        debtReduction: debtReduction || undefined,
        items: ret.items.map((i) => `${i.productName} × ${i.quantity}`).join(', '),
        reason: ret.reason,
        approvedBy: ret.approvedBy?.name
      })
    });
    batch.update(doc(this.firestore, 'sales', ret.saleId), {
      ...(ret.refundAmount > 0 ? { refundedAmount: increment(ret.refundAmount) } : {}),
      ...(debtReduction ? { debtReturned: increment(debtReduction) } : {})
    });
    if (debtReduction) {
      batch.update(doc(this.firestore, 'debts', ret.debtId!), {
        totalAmount: increment(-debtReduction),
        remainingAmount: increment(-debtReduction),
        lastReturnId: returnRef.id
      });
    }
    this.adjustStockInBatch(
      batch,
      ret.items.map((item) => ({ productId: item.productId, delta: item.quantity }))
    );
    this.adjustBatchesInBatch(batch, ret.items.map((item) => item.batches), 1);

    return from(this.commit(batch).then(() => returnRef.id));
  }

  private adjustStockInBatch(batch: WriteBatch, moves: { productId: string; delta: number }[]) {
    // Same product on two lines must become one update — a batch rejects two
    // writes to one document.
    const byProduct = new Map<string, number>();
    for (const m of moves) byProduct.set(m.productId, (byProduct.get(m.productId) ?? 0) + m.delta);
    for (const [productId, delta] of byProduct) {
      if (delta === 0) continue;
      batch.update(doc(this.firestore, 'products', productId), {
        quantity: increment(delta),
        updatedAt: serverTimestamp()
      });
    }
  }

  /** Moves stock-batch quantities by the given slices (sign −1 = sale, +1 = return). */
  private adjustBatchesInBatch(batch: WriteBatch, slices: (BatchAllocation[] | undefined)[], sign: 1 | -1) {
    for (const [batchId, qty] of mergeAllocations(slices)) {
      if (!qty) continue;
      batch.update(doc(this.firestore, 'stockBatches', batchId), {
        quantity: increment(sign * qty),
        updatedAt: serverTimestamp()
      });
    }
  }

  private commit(batch: WriteBatch): Promise<void> {
    return commitOrQueue(batch);
  }
}

/**
 * Commits a write batch, but does not keep the till waiting without a connection:
 * offline, Firestore resolves `commit()` only once the server acks, so after a short
 * grace period this resolves anyway — the writes are already in the local cache and
 * sync when the connection returns.
 */
export function commitOrQueue(batch: WriteBatch): Promise<void> {
  const committed = batch.commit();
  const queued = new Promise<void>((resolve) => setTimeout(resolve, OFFLINE_COMMIT_GRACE_MS));
  committed.catch((err) => console.error('Batch commit failed after grace period:', err));
  return Promise.race([committed, queued]);
}

/**
 * Drops `undefined` at every depth (sale lines, debt lines too). Firestore's
 * batch.set() throws synchronously on an undefined field anywhere in the document —
 * e.g. an older product without a categoryId — which used to leave the POS stuck in
 * "submitting". Only plain objects and arrays are walked, so serverTimestamp() /
 * increment() sentinels, Timestamps and Dates pass through untouched.
 */
export function stripUndefined<T>(data: T): T {
  if (Array.isArray(data)) return data.map((v) => stripUndefined(v)) as T;
  if (data && typeof data === 'object' && Object.getPrototypeOf(data) === Object.prototype) {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) result[key] = stripUndefined(value);
    }
    return result as T;
  }
  return data;
}
