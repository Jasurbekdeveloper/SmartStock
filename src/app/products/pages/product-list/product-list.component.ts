import { ActivatedRoute } from '@angular/router';
import { MatMenuModule } from '@angular/material/menu';
import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule, Router } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatDialog } from '@angular/material/dialog';
import { Product, ProductService } from '../../../core/services/product.service';
import { CategoryService } from '../../../core/services/category.service';
import { AuthService } from '../../../core/services/auth.service';
import { roleCan } from '../../../core/auth/permissions';
import { AuditLogService } from '../../../core/services/audit-log.service';
import { TranslatePipe } from '../../../core/pipes/translate.pipe';
import { SumPipe } from '../../../core/pipes/sum.pipe';
import { CurrencyDisplayPipe } from '../../../core/pipes/currency-display.pipe';
import { BarcodeLabelDialogComponent } from '../../../shared/components/barcode-label-dialog/barcode-label-dialog.component';
import { LabelItem } from '../../../core/utils/labels';
import { TranslationService } from '../../../core/services/translation.service';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { createPagination } from '../../../core/utils/pagination';
import { normalizeForSearch } from '../../../core/utils/uzbek-transliteration';
import { variantLabel } from '../../../core/utils/product-variants';
import { BatchService } from '../../../core/services/batch.service';
import { ProductBatchSummary, batchesByProduct, summarizeBatches } from '../../../core/utils/batches';
import { expiryState } from '../../../core/utils/price-tier';
import { catchError, of } from 'rxjs';

@Component({
  selector: 'app-product-list',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    TranslatePipe,
    TranslateModule,
    SumPipe,
    CurrencyDisplayPipe,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatTooltipModule,
    MatMenuModule,
    MatFormFieldModule,
    MatInputModule,
    MatDatepickerModule,
    MatPaginatorModule
  ],
  templateUrl: './product-list.component.html',
  styleUrl: './product-list.component.css'
})
export class ProductListComponent {
  private productService = inject(ProductService);
  private categoryService = inject(CategoryService);
  private authService = inject(AuthService);
  private auditLogService = inject(AuditLogService);
  private router = inject(Router);
  private dialog = inject(MatDialog);
  private translation = inject(TranslationService);

  products = toSignal(this.productService.getProducts(), { initialValue: [] });
  categories = toSignal(this.categoryService.getCategories(), { initialValue: [] });
  private batchSummaries = toSignal(
    inject(BatchService)
      .getActiveBatches()
      .pipe(catchError(() => of([]))),
    { initialValue: [] }
  );
  private summaries = computed(() => {
    const out = new Map<string, ProductBatchSummary>();
    for (const [id, list] of batchesByProduct(this.batchSummaries())) out.set(id, summarizeBatches(list));
    return out;
  });

  /** Nearest best-before date of what is in stock, and how urgent it is. */
  expiryBadge(product: Product): { date: Date; state: string } | null {
    const s = this.summaries().get(product.id);
    if (s?.nearestExpiry) return { date: s.nearestExpiry, state: s.state };
    if (product.expiryDate) return { date: product.expiryDate, state: expiryState(product.expiryDate) };
    return null;
  }

  private currentUser = toSignal(this.authService.currentUser$, { initialValue: null });
  /** Cost price is purchasing/margin data — cashiers only need the selling price. */
  canSeeCost = computed(() => roleCan(this.currentUser()?.role, 'products.viewCost'));
  readonly variantLabel = variantLabel;
  /** Create/edit/delete/import — same permission as the product routes and firestore.rules' staff check. */
  canManage = computed(() => roleCan(this.currentUser()?.role, 'products.manage'));

  searchQuery = signal('');
  fromDate = signal<Date | null>(null);
  toDate = signal<Date | null>(null);
  /** Opened from the categories page with ?category=<id>. */
  categoryFilter = signal<string | null>(inject(ActivatedRoute).snapshot.queryParamMap.get('category'));
  stockFilter = signal<'all' | 'low' | 'out'>('all');

  summary = computed(() => {
    const list = this.products();
    return {
      count: list.length,
      low: list.filter((p) => p.quantity > 0 && this.isLowStock(p)).length,
      out: list.filter((p) => p.quantity <= 0).length,
      costValue: list.reduce((s, p) => s + Math.max(0, p.quantity) * (p.cost || 0), 0),
      retailValue: list.reduce((s, p) => s + Math.max(0, p.quantity) * (p.price || 0), 0)
    };
  });

  setCategory(id: string | null) {
    this.categoryFilter.set(id);
    this.pagination.reset();
  }

  setStockFilter(f: 'all' | 'low' | 'out') {
    this.stockFilter.set(f);
    this.pagination.reset();
  }

  initials(name: string): string {
    return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
  }

  private searchText = computed(
    () =>
      new Map(
        this.products().map((p) => [
          p.id,
          [p.name, variantLabel(p), p.sku ?? '', ...(p.searchKeywords ?? [])].map((t) => normalizeForSearch(t)).join('\u0000')
        ])
      )
  );

  filteredProducts = computed(() => {
    const rawQuery = this.searchQuery().trim();
    const query = rawQuery.toLowerCase();
    // Cross-script normalization (13-band) so a query typed in Cyrillic matches a
    // Latin product name and vice versa. Barcode matching is unaffected — still a
    // plain lowercased substring check.
    const normalizedQuery = normalizeForSearch(rawQuery);
    const from = this.fromDate();
    const to = this.toDate();
    const category = this.categoryFilter();
    const stock = this.stockFilter();
    const searchText = this.searchText();

    return this.products().filter((product) => {
      if (category && product.categoryId !== category) return false;
      if (stock === 'out' && product.quantity > 0) return false;
      if (stock === 'low' && !(product.quantity > 0 && this.isLowStock(product))) return false;
      if (query) {
        // Name, variant, SKU and synonyms (e.g. "truba" tagged on "quvur"), normalised
        // once per catalogue change in searchText — not per product per keystroke.
        const matchesText = (searchText.get(product.id) ?? '').includes(normalizedQuery);
        const matchesBarcode = product.barcode?.toLowerCase().includes(query);
        if (!matchesText && !matchesBarcode) return false;
      }

      if (from || to) {
        if (!product.createdAt) return false;
        const createdAt = new Date(product.createdAt);
        if (from && createdAt < from) return false;
        if (to) {
          const toEnd = new Date(to);
          toEnd.setHours(23, 59, 59, 999);
          if (createdAt > toEnd) return false;
        }
      }

      return true;
    });
  });

  pagination = createPagination(this.filteredProducts);

  clearFilters() {
    this.searchQuery.set('');
    this.categoryFilter.set(null);
    this.stockFilter.set('all');
    this.fromDate.set(null);
    this.toDate.set(null);
    this.pagination.reset();
  }

  onSearchChange(value: string) {
    this.searchQuery.set(value);
    this.pagination.reset();
  }

  onFromDateChange(value: Date | null) {
    this.fromDate.set(value);
    this.pagination.reset();
  }

  onToDateChange(value: Date | null) {
    this.toDate.set(value);
    this.pagination.reset();
  }

  categoryName(categoryId: string): string {
    return this.categories().find((c) => c.id === categoryId)?.name ?? '';
  }

  private labelItem(product: Product, copies = 1): LabelItem {
    const variant = variantLabel(product);
    return {
      name: variant ? `${product.name} — ${variant}` : product.name,
      barcode: product.barcode || product.sku || '',
      price: product.price,
      unit: product.unit ? this.translation.translate('units.' + product.unit) : null,
      copies
    };
  }

  showBarcode(product: Product) {
    this.dialog.open(BarcodeLabelDialogComponent, { data: { items: [this.labelItem(product)] }, maxWidth: '96vw' });
  }

  /** Labels for every product in the current filter (search, category…), one each to start. */
  printLabels() {
    const items = this.filteredProducts().slice(0, 300).map((p) => this.labelItem(p));
    this.dialog.open(BarcodeLabelDialogComponent, { data: { items }, maxWidth: '96vw' });
  }

  isLowStock(product: Product): boolean {
    return !!product.minQuantity && product.quantity <= product.minQuantity;
  }

  deleteProduct(product: Product) {
    this.dialog
      .open(ConfirmDialogComponent, {
        data: { titleKey: 'buttons.delete', messageKey: 'products.deleteConfirm' }
      })
      .afterClosed()
      .subscribe((confirmed) => {
        if (confirmed) {
          // Log right after the delete actually succeeds — a delete that fails
          // shouldn't produce a log entry claiming it happened.
          this.productService.deleteProduct(product.id).subscribe(() => {
            this.auditLogService
              .log({
                action: 'product_delete',
                entityType: 'product',
                entityId: product.id,
                before: product,
                after: undefined
              })
              .subscribe();
          });
        }
      });
  }

  editProduct(id: string) {
    this.router.navigate(['/products/edit', id]);
  }
}
