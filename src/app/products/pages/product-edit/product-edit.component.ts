import { SettingsService } from '../../../core/services/settings.service';
import { productSaveErrorText } from '../../../core/utils/product-save-error';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatDialog } from '@angular/material/dialog';
import { Product, ProductService } from '../../../core/services/product.service';
import { CategoryService } from '../../../core/services/category.service';
import { AuthService } from '../../../core/services/auth.service';
import { roleCan } from '../../../core/auth/permissions';
import { AuditLogService } from '../../../core/services/audit-log.service';
import { TranslatePipe } from '../../../core/pipes/translate.pipe';
import { PRODUCT_UNITS } from '../../../core/constants/units';
import { emptyExtras, extrasFromProduct, extrasToProductFields, initialBatchFromExtras, validateExtras } from '../../../core/utils/product-extras';
import { SumPipe } from '../../../core/pipes/sum.pipe';
import { BatchService } from '../../../core/services/batch.service';
import { StockService } from '../../../core/services/stock.service';
import { StockBatch, sortFefo } from '../../../core/utils/batches';
import { expiryState } from '../../../core/utils/price-tier';
import { ExpiryDateDialogComponent, ExpiryDateDialogData } from '../../../stock/components/expiry-date-dialog/expiry-date-dialog.component';
import { ProductExtrasComponent } from '../../components/product-extras/product-extras.component';
import { ImageDropzoneComponent, isAcceptableImage } from '../../../shared/components/image-dropzone/image-dropzone.component';
import { CurrencyDisplayPipe } from '../../../core/pipes/currency-display.pipe';
import { TranslationService } from '../../../core/services/translation.service';
import { StorageService } from '../../../core/services/storage.service';
import { firstValueFrom, take } from 'rxjs';
import { generateStoreBarcode, isValidMxikCode } from '../../../core/utils/product-identifiers';
import { MxikPickerDialogComponent, MxikPickerData } from '../../../shared/components/mxik-picker-dialog/mxik-picker-dialog.component';
import { MxikSelection } from '../../../core/services/mxik.service';
import { validateAttributeRows, validateProductForm } from '../../../core/utils/product-form-validation';
import {
  legacyColorSize, MAX_VARIANT_AXES, presetExamples, ProductAttribute, productAttributes, VARIANT_ATTRIBUTE_PRESETS
} from '../../../core/utils/product-variants';
import { FieldErrorState } from '../../../shared/forms/field-error-state';
import { mergeKeywordsInput, parseKeywordsInput, suggestSearchKeywords } from '../../../core/utils/search-keywords';
import { priceMargin } from '../../../core/utils/price-margin';
import { formatNumber } from '../../../core/utils/format-number';
import { NumericInputDirective } from '../../../shared/directives/numeric-input.directive';
import { imageUploadErrorKey } from '../../../core/utils/image-compress';

@Component({
  selector: 'app-product-edit',
  standalone: true,
  imports: [SumPipe, NumericInputDirective, 
    CommonModule,
    FormsModule,
    RouterModule,
    TranslatePipe,
    TranslateModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatIconModule,
    MatTooltipModule,
    MatAutocompleteModule,
    ProductExtrasComponent,
    ImageDropzoneComponent,
    CurrencyDisplayPipe
  ],
  templateUrl: './product-edit.component.html',
  styleUrl: './product-edit.component.css'
})
export class ProductEditComponent implements OnInit, OnDestroy {
  private productService = inject(ProductService);
  private stockService = inject(StockService);
  private categoryService = inject(CategoryService);
  private authService = inject(AuthService);
  private auditLogService = inject(AuditLogService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private dialog = inject(MatDialog);
  private storageService = inject(StorageService);
  private batchService = inject(BatchService);
  /** Units of this product already in dated batches; null until loaded. */
  batchedQty = signal<number | null>(null);
  /** Batches with stock left, nearest expiry first — their dates can be changed here. */
  activeBatches = signal<StockBatch[]>([]);
  changingBatch = signal<string | null>(null);

  batchState(b: StockBatch) {
    return expiryState(b.expiryDate);
  }

  /** Extend or correct one batch's best-before date on a calendar. */
  changeBatchDate(p: Product, b: StockBatch) {
    const data: ExpiryDateDialogData = {
      productName: p.name,
      expiryDate: b.expiryDate,
      manufactureDate: b.manufactureDate,
      detail: `${b.batchNo ? '#' + b.batchNo + ' · ' : ''}${formatNumber(b.quantity, 3)} ${this.unitLabel(p.unit)}`
    };
    this.dialog
      .open(ExpiryDateDialogComponent, { data, width: '380px', autoFocus: false })
      .afterClosed()
      .subscribe((date: Date | undefined) => {
        if (!date) return;
        this.changingBatch.set(b.id);
        this.batchService.updateExpiry(b, date).subscribe({
          next: () => this.changingBatch.set(null),
          error: (err) => {
            console.error('Change expiry error:', err);
            this.changingBatch.set(null);
            this.errorKey.set('messages.error');
          }
        });
      });
  }

  /** Stock on hand with no batch yet (tracking just switched on, or an old single
   *  expiry date): the form asks for its dates once, then it is a normal batch. */
  undatedStock(p: Product): number {
    const batched = this.batchedQty();
    if (!this.extras.trackExpiry || batched === null) return 0;
    return Math.max(0, Math.round((p.quantity - batched) * 1000) / 1000);
  }

  categories = toSignal(this.categoryService.getCategories(), { initialValue: [] });
  readonly units = PRODUCT_UNITS;
  product = signal<Product | null>(null);
  /** Pristine snapshot captured right after load — `product` itself gets mutated
   *  in place by the form's `[(ngModel)]` bindings, so this is the only place the
   *  "before" values for the audit-log diff can still be read from at save time. */
  private originalProduct = signal<Product | null>(null);

  private currentUser = toSignal(this.authService.currentUser$, { initialValue: null });
  /** Cost price is purchasing/margin data — cashiers only need the selling price. */
  canSeeCost = computed(() => roleCan(this.currentUser()?.role, 'products.viewCost'));
  readonly marginSettings = inject(SettingsService);
  /** Markup and margin on the price without VAT — the same profit the sale will book. */
  readonly margin = (cost: number | null | undefined, price: number | null | undefined) => priceMargin(cost, price, { vatRate: this.marginSettings.vatRate(), pricesIncludeVat: this.marginSettings.pricesIncludeVat() });
  readonly formatNumber = formatNumber;

  submitting = signal(false);
  errorKey = signal<string | null>(null);


  /** Free-text comma-separated synonyms/loanwords, e.g. "truba, quvur shlangi" —
   *  pre-filled from the loaded product's `searchKeywords` (see `ngOnInit`) and
   *  split/trimmed back at save time. A signal (not a plain field) for the same
   *  zoneless reason as the other form signals here. */
  searchKeywordsInput = signal('');
  keywordList = computed(() => parseKeywordsInput(this.searchKeywordsInput()));

  readonly mxikInvalid = (code: string) => !!code.trim() && !isValidMxikCode(code);
  private cdr = inject(ChangeDetectorRef);

  pickMxik(p: Product) {
    this.dialog
      .open<MxikPickerDialogComponent, MxikPickerData, MxikSelection>(MxikPickerDialogComponent, {
        data: { name: p.name, barcode: p.barcode, currentCode: p.mxikCode, unit: p.unit },
        maxWidth: '96vw'
      })
      .afterClosed()
      .subscribe((sel) => {
        if (!sel) return;
        p.mxikCode = sel.mxikCode;
        p.mxikName = sel.mxikName;
        p.packageCode = sel.packageCode;
        p.packageName = sel.packageName;
        // Fields set after a dialog: zoneless Angular has to be told to redraw.
        this.cdr.markForCheck();
      });
  }
  generating = signal(false);

  /** Characteristics of this variant (Hajm = 80 L...), edited as name/value rows.
   *  Older products get theirs from color/size (see productAttributes). */
  attributeRows = signal<ProductAttribute[]>([]);
  readonly maxAxes = MAX_VARIANT_AXES;
  readonly axisExamples = presetExamples;

  presetOptions(typed: string, index: number) {
    const used = new Set(this.attributeRows().filter((_, j) => j !== index).map((a) => a.name.trim().toLowerCase()));
    const query = typed.trim().toLowerCase();
    return VARIANT_ATTRIBUTE_PRESETS.filter((p) => !used.has(p.name.toLowerCase()) && p.name.toLowerCase().includes(query));
  }

  addAttribute(): void {
    if (this.attributeRows().length < MAX_VARIANT_AXES) this.attributeRows.update((rows) => [...rows, { name: '', value: '' }]);
  }

  removeAttribute(index: number): void {
    this.attributeRows.update((rows) => rows.filter((_, j) => j !== index));
  }

  /** SKUs/barcodes of the store's other products, loaded on submit for the duplicate check. */
  private takenIds = signal<string[]>([]);
  /** Which field is wrong, so it can be marked red (see FieldErrorState). */
  readonly fields = new FieldErrorState(() => {
    const product = this.product();
    return product
      ? {
          ...validateProductForm(product, [], { requireCost: this.canSeeCost(), taken: this.takenIds() }),
          ...validateAttributeRows(this.attributeRows())
        }
      : {};
  });

  /** Adds the name's suggestions (other script + synonyms) to the current keywords. */
  addSuggestedKeywords(): void {
    const name = this.product()?.name ?? '';
    this.searchKeywordsInput.update((input) => mergeKeywordsInput(input, suggestSearchKeywords(name)));
  }

  removeKeyword(keyword: string): void {
    this.searchKeywordsInput.set(this.keywordList().filter((k) => k !== keyword).join(', '));
  }

  /** Fills an in-store EAN-13 for goods without a barcode, unique against the catalog. */
  async generateBarcode(): Promise<void> {
    if (!this.product()) return;
    this.generating.set(true);
    try {
      const existing = await firstValueFrom(this.productService.getProducts());
      const code = generateStoreBarcode(existing.flatMap((p) => [p.barcode, p.sku]));
      this.product.update((p) => (p ? { ...p, barcode: code } : p));
    } catch (err) {
      console.error('Generate barcode error:', err);
      this.errorKey.set('messages.error');
    } finally {
      this.generating.set(false);
    }
  }
  imageFile: File | null = null;
  imagePreview = signal<string | null>(null);

  ngOnDestroy(): void {
    const preview = this.imagePreview();
    if (preview) URL.revokeObjectURL(preview);
  }

  /** Wholesale price, alternate units, expiry/batch (see ProductExtrasComponent). */
  extras = emptyExtras();
  private translation = inject(TranslationService);

  unitLabel(unit: string | undefined): string {
    if (!unit) return '';
    return (PRODUCT_UNITS as readonly string[]).includes(unit) ? this.translation.translate('units.' + unit) : unit;
  }

  selectImageFile(file: File): void {
    if (!isAcceptableImage(file)) {
      this.errorKey.set('products.invalidImage');
      return;
    }
    const oldPreview = this.imagePreview();
    if (oldPreview) URL.revokeObjectURL(oldPreview);
    this.imageFile = file;
    this.imagePreview.set(URL.createObjectURL(file));
    this.errorKey.set(null);
  }

  ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.batchService.getBatchesForProduct(id).subscribe({
        next: (batches) => {
          this.batchedQty.set(batches.reduce((s, b) => s + Math.max(0, b.quantity), 0));
          this.activeBatches.set(sortFefo(batches));
        },
        error: () => this.batchedQty.set(0)
      });
      // One read: a live listener would reset the form whenever a sale changes the stock.
      this.productService.getProductById(id).pipe(take(1)).subscribe({
        next: (product) => {
          this.product.set(product ?? null);
          this.originalProduct.set(product ? { ...product } : null);
          this.extras = extrasFromProduct(product ?? {});
          this.searchKeywordsInput.set(product?.searchKeywords?.join(', ') ?? '');
          this.attributeRows.set(product ? productAttributes(product).map((a) => ({ ...a })) : []);
        },
        error: (err) => {
          console.error('Load product error:', err);
          this.errorKey.set('messages.error');
        }
      });
    }
  }

  async scanBarcode() {
    const { BarcodeScannerDialogComponent } = await import(
      '../../../shared/components/barcode-scanner-dialog/barcode-scanner-dialog.component'
    );
    this.dialog
      .open(BarcodeScannerDialogComponent, { width: '420px' })
      .afterClosed()
      .subscribe((code: string | undefined) => {
        if (code) {
          this.product.update((p) => (p ? { ...p, barcode: code } : p));
        }
      });
  }

  updateProduct(): void {
    void this.updateProductAsync();
  }

  private async updateProductAsync(): Promise<void> {
    const product = this.product();
    if (!product) return;

    if (!this.fields.check()) {
      this.errorKey.set('products.fixHighlighted');
      return;
    }
    const before = this.originalProduct();

    this.submitting.set(true);
    this.errorKey.set(null);

    const undated = this.undatedStock(product);
    const extrasError = validateExtras(this.extras, { batchQuantity: undated });
    if (extrasError) {
      this.errorKey.set(extrasError);
      this.submitting.set(false);
      return;
    }
    const searchKeywords = parseKeywordsInput(this.searchKeywordsInput());
    const attributes = this.attributeRows()
      .map((a) => ({ name: a.name.trim(), value: a.value.trim() }))
      .filter((a) => a.name && a.value);
    let payload: Product = {
      ...product,
      attributes: attributes.length > 0 ? attributes : undefined,
      ...legacyColorSize(attributes),
      ...extrasToProductFields(this.extras, product.unit),
      searchKeywords: searchKeywords.length > 0 ? searchKeywords : undefined,
      mxikCode: product.mxikCode?.trim() || null
    };

    try {
      const existing = await firstValueFrom(this.productService.getProducts());
      this.takenIds.set(existing
        .filter((item) => item.id !== product.id)
        .flatMap((item) => [item.barcode, item.sku].filter((v): v is string => !!v)));
      if (!this.fields.check()) {
        this.errorKey.set('products.fixHighlighted');
        this.submitting.set(false);
        return;
      }
      if (this.imageFile) {
        try {
          payload = { ...payload, imageUrl: await firstValueFrom(this.storageService.uploadProductImage(this.imageFile)) };
        } catch (err) {
          console.error('Upload product image error:', err);
          this.errorKey.set(imageUploadErrorKey(err));
          this.submitting.set(false);
          return;
        }
      }
      // Stock is never written as a plain number from this form: sales made while it
      // was open would be lost. A changed quantity is booked as a stock correction
      // (history + audit log) by the difference to what the form showed.
      const { quantity: newQuantity, id: _id, ...fields } = payload;
      await firstValueFrom(this.productService.updateProduct(product.id, fields));
      const shownQuantity = before?.quantity ?? newQuantity;
      if (Math.abs(newQuantity - shownQuantity) > 1e-9) {
        await firstValueFrom(
          this.stockService.adjustStock({
            productId: product.id,
            currentQuantity: shownQuantity,
            countedQuantity: newQuantity,
            mode: 'delta',
            notes: 'products.editCorrection'
          })
        );
      }
      const stockBatch = initialBatchFromExtras(this.extras, undated, payload.cost || undefined);
      if (stockBatch) await firstValueFrom(this.batchService.create(product.id, stockBatch));
      // The product is saved by now: a failing history entry must not report the save as failed.
      try {
        this.logProductChanges(before, payload);
      } catch (err) {
        console.error('Audit log error:', err);
      }
      await this.router.navigate(['/products/list']);
    } catch (err) {
      console.error('Update product error:', err);
      this.errorKey.set(productSaveErrorText(err, (k) => this.translation.translate(k)));
      this.submitting.set(false);
    }
  }

  /** Diffs every field between the pristine "before" snapshot and the saved
   *  product; logs nothing if nothing actually changed. */
  private logProductChanges(before: Product | null, after: Product) {
    if (!before) return;

    const keys = new Set<keyof Product>([...Object.keys(before), ...Object.keys(after)] as (keyof Product)[]);
    const beforeDiff: Record<string, unknown> = {};
    const afterDiff: Record<string, unknown> = {};

    for (const key of keys) {
      // Plain !== would flag array/object fields (e.g. altUnits) as "changed" on every
      // save even when their contents are identical, since the payload is always a
      // freshly-spread object with new references — so those compare by value instead.
      const beforeVal = before[key];
      const afterVal = after[key];
      const changed =
        typeof beforeVal === 'object' && beforeVal !== null || typeof afterVal === 'object' && afterVal !== null
          ? JSON.stringify(beforeVal) !== JSON.stringify(afterVal)
          : beforeVal !== afterVal;
      if (changed) {
        beforeDiff[key as string] = beforeVal;
        afterDiff[key as string] = afterVal;
      }
    }

    if (Object.keys(afterDiff).length === 0) return;

    this.auditLogService
      .log({
        action: 'product_update',
        entityType: 'product',
        entityId: after.id,
        before: beforeDiff,
        after: afterDiff
      })
      .subscribe({ error: (err) => console.error('Audit log error:', err) });
  }
}
