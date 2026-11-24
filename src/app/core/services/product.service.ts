import { SettingsService } from './settings.service';
import { CategoryService } from './category.service';
import { AuditLogService } from './audit-log.service';
import type { AltUnit } from '../utils/alt-units-parser.util';
import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom, from } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getCountFromServer,
  increment,
  orderBy,
  serverTimestamp,
  updateDoc,
  writeBatch
} from 'firebase/firestore';
import { FIRESTORE } from '../firebase/firebase.providers';
import { fromCollectionQuery, fromDocRef, sharedStream } from '../firebase/firestore.utils';
import { AuthService } from './auth.service';
import { requireTenantId, tenantQuery, withTenant } from './tenant-data';
import { TenantService } from './tenant.service';
import { ProductAttribute } from '../utils/product-variants';
import { NewBatchInput, batchDocData } from './batch.service';

export interface Product {
  id: string;
  name: string;
  /** Pinned to the front of the till's "Popular" grid (product form). */
  posPinned?: boolean;
  barcode: string;
  price: number;
  cost: number;
  quantity: number;
  unit: string;
  /** Optional alternate sale units (e.g. primary "dona", alts "quti"/"karobka") — stock
   *  quantity itself always stays in the primary unit; this is only used to let POS/staff
   *  enter quantities in a more convenient unit and convert on the fly. `factor` is how
   *  many primary units make up 1 of that alt unit (e.g. unit "quti", factor 20 → 1 quti = 20 dona). */
  altUnits?: AltUnit[];
  /** Optional extra search terms (synonyms/loanwords/abbreviations) an admin can tag
   *  onto a product so it's also found under a name it isn't actually called — e.g. a
   *  product named "Quvur" tagged with "truba" (both mean "pipe"). Unlike
   *  `normalizeForSearch()`'s Latin/Cyrillic script matching, this covers genuinely
   *  different words with the same meaning, which has no deterministic mapping. */
  searchKeywords?: string[];
  /** MXIK (IKPU) — 17-digit code from the tax committee classifier (tasnif.soliq.uz).
   *  null until the store fills it in; needed once fiscal/tax integration arrives. */
  mxikCode?: string | null;
  /** Catalogue name of the MXIK code, shown under the field so the code is recognisable. */
  mxikName?: string | null;
  /** Sold only with a scanned Asl belgisi (Data Matrix) code per unit — water, drinks,
   *  beer, alcohol, tobacco... Set by hand, or automatically on the first marking scan. */
  markingRequired?: boolean;
  /** Package / unit code (o'lchov birligi) of the MXIK code — goes on the fiscal receipt. */
  packageCode?: string | null;
  packageName?: string | null;
  /** What tells this variant apart from the others in its family, e.g. Hajm = 80 L.
   *  `color`/`size` below are kept in sync for "Rang"/"O'lcham" (older screens, Excel import). */
  attributes?: ProductAttribute[];
  minQuantity?: number;
  /** Optional wholesale price per primary unit. Applied in the POS when the cashier
   *  switches the ticket to wholesale, or automatically from `wholesaleMinQty`. */
  wholesalePrice?: number | null;
  /** Quantity (primary unit) from which a line switches to the wholesale price by itself. 0/absent = manual only. */
  wholesaleMinQty?: number | null;
  /** Stock is kept in dated batches (`stockBatches`): every delivery asks for its
   *  expiry, sales take the nearest expiry first. Off for goods that don't spoil. */
  trackExpiry?: boolean;
  /** Typical shelf life in days — fills the expiry date from the manufacture date. */
  shelfLifeDays?: number | null;
  /** @deprecated Single expiry date from before batches existed. Still read (shown
   *  as one batch) until the product is edited, which turns it into a real batch. */
  expiryDate?: Date | null;
  /** @deprecated See expiryDate. */
  batchNo?: string | null;
  categoryId: string;
  description?: string;
  sku?: string;
  color?: string;
  size?: string;
  familyId?: string;
  imageUrl?: string;
  variantImageUrl?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

@Injectable({
  providedIn: 'root'
})
export class ProductService {
  private firestore = inject(FIRESTORE);
  private authService = inject(AuthService);
  private auditLog = inject(AuditLogService);
  private categoryService = inject(CategoryService);
  private settingsService = inject(SettingsService);
  private tenantService = inject(TenantService);

  getProducts(): Observable<Product[]> {
    const tenantId = requireTenantId(this.authService);
    return sharedStream(`products:${tenantId}`, () =>
      fromCollectionQuery<Product>(tenantQuery(this.firestore, 'products', tenantId, orderBy('name')))
    );
  }

  getProductById(id: string): Observable<Product | undefined> {
    return fromDocRef<Product>(doc(this.firestore, 'products', id));
  }

  addProduct(product: Omit<Product, 'id'>, initialBatch?: NewBatchInput): Observable<string> {
    return this.addProducts([product], [initialBatch]).pipe(map((ids) => ids[0]));
  }

  /**
   * Creates products in one atomic write (chunked past Firestore's 500-write batch
   * limit). `initialBatches[i]`, when given, is the first stock batch of product i —
   * written in the same batch, so a tracked product never exists without its dates.
   * Resolves with the new product ids, in input order.
   */
  addProducts(products: Omit<Product, 'id'>[], initialBatches?: (NewBatchInput | undefined)[]): Observable<string[]> {
    return from(this.addProductsAsync(products, initialBatches));
  }

  /** Throws PRODUCT_LIMIT_REACHED when the store's plan caps the catalog size. */
  private async assertProductLimit(tenantId: string, adding: number): Promise<void> {
    const max = this.tenantService.tenant()?.maxProducts;
    if (!max) return;
    const current = await getCountFromServer(tenantQuery(this.firestore, 'products', tenantId));
    if (current.data().count + adding > max) {
      throw new Error('PRODUCT_LIMIT_REACHED');
    }
  }

  /**
   * A barcode or SKU belongs to one product only: a scan must never find two. Checked
   * against the catalogue and within the new products themselves (every entry path —
   * form, quick entry, import — goes through addProducts / updateProduct).
   * Throws `DUPLICATE_CODE:<code>`.
   */
  private async assertUniqueCodes(items: { id?: string; barcode?: string | null; sku?: string | null }[]): Promise<void> {
    const existing = await firstValueFrom(this.getProducts());
    const owner = new Map<string, string>();
    for (const p of existing) {
      for (const code of [p.barcode, p.sku]) {
        const c = code?.trim().toLowerCase();
        if (c) owner.set(c, p.id);
      }
    }
    const seen = new Map<string, number>();
    items.forEach((item, index) => {
      const own = new Set([item.barcode, item.sku].map((c) => c?.trim().toLowerCase()).filter((c): c is string => !!c));
      for (const c of own) {
        const taken = owner.get(c);
        if (taken && taken !== item.id) throw new Error(`DUPLICATE_CODE:${c}`);
        const other = seen.get(c);
        if (other !== undefined && other !== index) throw new Error(`DUPLICATE_CODE:${c}`);
        seen.set(c, index);
      }
    });
  }

  private async addProductsAsync(products: Omit<Product, 'id'>[], initialBatches?: (NewBatchInput | undefined)[]): Promise<string[]> {
    const tenantId = requireTenantId(this.authService);
    await this.assertProductLimit(tenantId, products.length);
    await this.assertUniqueCodes(products);
    // No own low-stock threshold → the store's default (Settings → till rules).
    const defaultMin = this.settingsService.posPolicy().defaultMinQuantity;
    if (defaultMin > 0) products = products.map((p) => (p.minQuantity ? p : { ...p, minQuantity: defaultMin }));
    // Every product has a category: none chosen → "Boshqa".
    if (products.some((p) => !p.categoryId)) {
      const fallback = await this.categoryService.ensureDefaultCategory();
      products = products.map((p) => (p.categoryId ? p : { ...p, categoryId: fallback }));
    }
    const ids: string[] = [];
    // ≤ 2 writes per product (product + first batch), so 200 products stay under 500.
    for (let start = 0; start < products.length; start += 200) {
      const batch = writeBatch(this.firestore);
      products.slice(start, start + 200).forEach((product, offset) => {
        const productRef = doc(collection(this.firestore, 'products'));
        ids.push(productRef.id);
        // Firestore rejects explicit undefined values for optional product metadata.
        const data: Record<string, unknown> = {
          ...withTenant(product, tenantId),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        };
        for (const key of Object.keys(data)) {
          if (data[key] === undefined) delete data[key];
        }
        batch.set(productRef, data);
        // A single product gets its own audit entry; bulk imports log one summary elsewhere.
        if (products.length === 1) {
          this.auditLog.logInBatch(batch, {
            action: 'product_created',
            entityType: 'product',
            entityId: productRef.id,
            entityName: product.name,
            after: { price: product.price, cost: product.cost, quantity: product.quantity, barcode: product.barcode || null }
          });
        }
        const first = initialBatches?.[start + offset];
        if (first && first.quantity > 0) {
          batch.set(doc(collection(this.firestore, 'stockBatches')), batchDocData(productRef.id, first, tenantId));
        }
      });
      await batch.commit();
    }
    return ids;
  }

  updateProduct(id: string, product: Partial<Product>): Observable<void> {
    if (product.barcode !== undefined || product.sku !== undefined) {
      return from(this.assertUniqueCodes([{ id, barcode: product.barcode, sku: product.sku }])).pipe(
        switchMap(() => this.writeProductUpdate(id, product))
      );
    }
    return this.writeProductUpdate(id, product);
  }

  private writeProductUpdate(id: string, product: Partial<Product>): Observable<void> {
    // Here an explicit `undefined` (e.g. clearing altUnits in the edit form) means
    // "remove this field" — convert it to Firestore's deleteField() sentinel so the
    // old value actually gets cleared instead of being silently skipped.
    const data: Record<string, unknown> = { ...product, updatedAt: serverTimestamp() };
    for (const key of Object.keys(data)) {
      if (data[key] === undefined) data[key] = deleteField();
    }
    return from(updateDoc(doc(this.firestore, 'products', id), data));
  }

  deleteProduct(id: string): Observable<void> {
    return from(deleteDoc(doc(this.firestore, 'products', id)));
  }

  /** Applies a relative quantity change (e.g. -2) without a read-then-write race. */
  adjustQuantity(id: string, delta: number): Observable<void> {
    return from(
      updateDoc(doc(this.firestore, 'products', id), {
        quantity: increment(delta),
        updatedAt: serverTimestamp()
      })
    );
  }
}
