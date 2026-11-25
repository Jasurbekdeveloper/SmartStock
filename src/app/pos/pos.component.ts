import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { Component, ElementRef, HostListener, OnInit, ViewChild, signal, inject, computed, effect, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { combineLatest, defer, firstValueFrom, from, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import { MatDialog } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatMenuModule } from '@angular/material/menu';
import { MatBadgeModule } from '@angular/material/badge';
import { Product, ProductService } from '../core/services/product.service';
import { CategoryService } from '../core/services/category.service';
import { PaymentMethod, Sale, SaleDebtInput, SaleItem, SalesService } from '../core/services/sales.service';
import { DebtService } from '../core/services/debt.service';
import { AuthService } from '../core/services/auth.service';
import { roleCan } from '../core/auth/permissions';
import { AltUnit, altUnitUnitPrice } from '../core/utils/alt-units-parser.util';
import { Approver } from '../core/services/approval-pin.service';
import { PinDialogComponent } from '../shared/components/pin-dialog/pin-dialog.component';
import { Shift, ShiftService, computeShiftTotals, insufficientCashMessage } from '../core/services/shift.service';
import { CashMovementService } from '../core/services/cash-movement.service';
import { CashMovementDialogComponent, CashMovementDialogData } from '../shared/components/cash-movement-dialog/cash-movement-dialog.component';
import { PriceTier, daysUntilExpiry, expiryState, hasWholesale, resolveTier, tierPrice } from '../core/utils/price-tier';
import { roundMoney } from '../core/utils/pos-math';
import { TranslationService } from '../core/services/translation.service';
import { ToastService } from '../core/services/toast.service';
import { SettingsService } from '../core/services/settings.service';
import { SumPipe } from '../core/pipes/sum.pipe';
import { CurrencyDisplayPipe } from '../core/pipes/currency-display.pipe';
import { CheckoutLineInput, calculateCheckout, generateReceiptNo, splitPayment } from '../core/utils/pos-math';
import { DEFAULT_RANGE_DAYS, daysAgo } from '../core/utils/date-range';
import { PosPaymentDialogComponent, PosPaymentDialogData, PosPaymentDialogResult } from './pos-payment-dialog/pos-payment-dialog.component';
import { PosSuccessDialogComponent, PosSuccessDialogData } from './pos-success-dialog/pos-success-dialog.component';
import { ConfirmDialogComponent } from '../shared/components/confirm-dialog/confirm-dialog.component';
import { BatchService } from '../core/services/batch.service';
import { ProductBatchSummary, allocateFefo, batchesByProduct, isBlockedExpired, summarizeBatches } from '../core/utils/batches';
import { createScannerGunDetector } from '../core/utils/scanner-input.util';
import { barcodeMatchesGtin, parseMarkingCode } from '../core/utils/marking';
import { FiscalReceipt, FiscalService, fiscalErrorText } from '../core/services/fiscal.service';
import { FiscalLine, FiscalLineInput, fiscalProblems, toFiscalLines, toTiyin } from '../core/utils/fiscal-receipt';
import { normalizeForSearch } from '../core/utils/uzbek-transliteration';
import { variantLabel } from '../core/utils/product-variants';
import { PRODUCT_UNITS } from '../core/constants/units';
import { NumericInputDirective } from '../shared/directives/numeric-input.directive';
import { NumpadComponent, applyNumpadKey, isKeyboardEntryTarget } from '../shared/components/numpad/numpad.component';
import { OnscreenKeyboardComponent, applyTextKey } from '../shared/components/onscreen-keyboard/onscreen-keyboard.component';
import { DebtPaymentDialogComponent } from '../shared/components/debt-payment-dialog/debt-payment-dialog.component';
import { SidebarStateService } from '../layout/sidebar/sidebar-state.service';
import { TenantService } from '../core/services/tenant.service';
import { ThemeService } from '../core/services/theme.service';
import { Language } from '../core/services/translation.service';

export type NumpadMode = 'qty' | 'price' | 'discount' | 'percent';
const NUMPAD_STORAGE_KEY = 'markethisob_pos_numpad';
const OSK_STORAGE_KEY = 'markethisob_pos_osk';
/** Tile colours (background, text) of products without a photo. One neutral tone:
 *  random hues carried no meaning and drowned the "out of stock" / "expired" badges. */
const TILE_TONES: [string, string][] = [['var(--surface-3)', 'var(--text-muted)']];

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
}

const isTouch = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/** Browsing without a search shows this many products at most, most-sold first. */
const BROWSE_LIMIT = 60;
const SEARCH_LIMIT = 120;
const VIEW_MODE_STORAGE_KEY = 'markethisob_pos_view';

@Component({
  selector: 'app-pos',
  standalone: true,
  imports: [MatProgressSpinnerModule, NumericInputDirective, NumpadComponent, OnscreenKeyboardComponent, 
    CommonModule,
    FormsModule,
    RouterModule,
    TranslateModule,
    SumPipe,
    CurrencyDisplayPipe,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule,
    MatMenuModule,
    MatBadgeModule
  ],
  templateUrl: './pos.component.html',
  styleUrl: './pos.component.css'
})
export class PosComponent implements OnInit {
  products = signal<Product[]>([]);
  cart = signal<CartItem[]>([]);
  /** Product id of the highlighted cart line — target of the +/- keys and the edit row. */
  selectedLineId = signal<string | null>(null);

  /** Carts a cashier has "held" mid-sale (e.g. a customer stepped away) so another
   *  customer can be served without losing the in-progress cart. Single-device
   *  convenience, so localStorage only. */
  heldCarts = signal<HeldCart[]>(this.loadHeldCartsFromStorage());

  searchQuery = signal('');
  /** null = "all categories". */
  selectedCategoryId = signal<string | null>(null);
  submitting = signal(false);

  /** Ticket-wide price tier; lines of products without a wholesale price stay retail. */
  priceTier = signal<PriceTier>('retail');
  viewMode = signal<'grid' | 'list'>(this.loadViewMode());

  private productService = inject(ProductService);
  private fiscal = inject(FiscalService);
  /** The fiscal receipt of the sale being paid, kept until that sale is saved. */
  private pendingFiscal: { key: string; code: string; receipt?: FiscalReceipt } | null = null;
  private categoryService = inject(CategoryService);
  private salesService = inject(SalesService);
  private debtService = inject(DebtService);
  private authService = inject(AuthService);
  private shiftService = inject(ShiftService);
  private translation = inject(TranslationService);
  private toast = inject(ToastService);
  private settingsService = inject(SettingsService);
  private dialog = inject(MatDialog);
  private router = inject(Router);
  private cashMovements = inject(CashMovementService);
  private batchService = inject(BatchService);
  sidebarState = inject(SidebarStateService);
  private tenantService = inject(TenantService);
  storeName = computed(() => this.tenantService.tenant()?.name ?? '');
  themeService = inject(ThemeService);

  // ------------------------------------------------------------ cashier menu (full-screen till)
  readonly languages: { code: Language; name: string }[] = [
    { code: 'uz', name: "O'zbekcha" },
    { code: 'uz-cyrillic', name: 'Ўзбекча' },
    { code: 'ru', name: 'Русский' },
    { code: 'en', name: 'English' }
  ];
  userInitials = computed(() => {
    const name = this.currentUser()?.displayName || this.currentUser()?.email || '?';
    return name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
  });
  currentLanguage(): string {
    return this.translation.getLanguage();
  }
  setLanguage(lang: Language) {
    this.translation.setLanguage(lang);
  }
  toggleTheme() {
    this.themeService.toggleTheme();
  }
  /** Sign out from the till; an unfinished cart is kept as a held cart first. */
  logout() {
    const doLogout = () => {
      if (this.cart().length > 0) this.holdCart();
      this.authService.logout();
      this.router.navigate(['/auth/login']);
    };
    if (this.cart().length === 0) {
      doLogout();
      return;
    }
    this.dialogOpen.set(true);
    this.dialog
      .open(ConfirmDialogComponent, { data: { titleKey: 'common.logout', messageKey: 'pos.logoutHoldsCart' } })
      .afterClosed()
      .subscribe((ok) => {
        this.dialogOpen.set(false);
        if (ok) doLogout();
      });
  }

  // ------------------------------------------------------------ touch: numpad & keyboard
  /** On-screen keypad under the ticket (quantity / price / discount of the selected line). */
  showNumpad = signal(readFlag(NUMPAD_STORAGE_KEY, true));
  numpadMode = signal<NumpadMode>('qty');
  /** Text typed on the keypad; while `numpadFresh`, the first key replaces the value. */
  numpadText = signal('');
  numpadFresh = signal(true);
  /** On-screen letter keyboard for the search box (default on touch screens). */
  oskEnabled = signal(readFlag(OSK_STORAGE_KEY, isTouch));
  oskOpen = signal(false);

  private readonly resetNumpad = effect(() => {
    this.selectedLineId();
    this.numpadMode();
    untracked(() => {
      this.numpadFresh.set(true);
      this.numpadText.set('');
    });
  });

  selectedLine = computed(() => this.cart().find((i) => i.productId === this.selectedLineId()));

  /** The selected line's current value in the keypad's mode. */
  numpadCurrent = computed(() => {
    const item = this.selectedLine();
    if (!item) return 0;
    switch (this.numpadMode()) {
      case 'qty':
        return this.cartLineDisplayQty(item);
      case 'price':
        return item.price;
      case 'discount':
        return item.discount ?? 0;
      case 'percent': {
        const gross = item.quantity * item.price;
        return gross > 0 ? Math.round(((item.discount ?? 0) / gross) * 1000) / 10 : 0;
      }
    }
  });

  numpadDisplay = computed(() => (this.numpadFresh() ? String(this.numpadCurrent()) : this.numpadText() || '0'));

  toggleNumpad() {
    this.showNumpad.update((v) => !v);
    writeFlag(NUMPAD_STORAGE_KEY, this.showNumpad());
  }

  toggleOsk() {
    this.oskEnabled.update((v) => !v);
    writeFlag(OSK_STORAGE_KEY, this.oskEnabled());
    this.oskOpen.set(this.oskEnabled());
  }

  selectLine(productId: string, mode: NumpadMode = 'qty') {
    if (mode === 'price' && !this.canEditPrice()) mode = 'qty';
    this.selectedLineId.set(productId);
    this.numpadMode.set(mode);
  }

  setNumpadMode(mode: NumpadMode) {
    if (mode === 'price' && !this.canEditPrice()) return;
    this.numpadMode.set(mode);
  }

  onNumpadInput(value: string) {
    this.numpadText.set(value);
    this.numpadFresh.set(false);
  }

  /** OK on the keypad: applies the typed value to the selected line. */
  commitNumpad() {
    const item = this.selectedLine();
    if (!item || this.numpadFresh()) return;
    const value = Number(this.numpadText()) || 0;
    switch (this.numpadMode()) {
      case 'qty':
        if (value > 0) this.updateQuantity(item.productId, value);
        else this.removeFromCart(item.productId);
        break;
      case 'price':
        if (value > 0) this.updatePrice(item.productId, value);
        break;
      case 'discount':
        this.updateLineDiscount(item.productId, value);
        break;
      case 'percent':
        this.updateLineDiscount(item.productId, roundMoney((item.quantity * item.price * Math.min(100, value)) / 100));
        break;
    }
    this.numpadFresh.set(true);
    this.numpadText.set('');
  }

  onSearchFocus() {
    if (this.oskEnabled()) this.oskOpen.set(true);
  }

  onOskKey(key: string) {
    this.searchQuery.set(applyTextKey(this.searchQuery(), key));
  }

  /** "Add the first result" on the on-screen keyboard. */
  addFirstResult() {
    const first = this.displayedProducts()[0];
    if (!first) return;
    this.addToCart(first);
    this.searchQuery.set('');
  }

  openDebtPayment() {
    this.dialogOpen.set(true);
    this.dialog
      .open(DebtPaymentDialogComponent, { width: '760px', maxWidth: '96vw', autoFocus: false, data: {} })
      .afterClosed()
      .subscribe(() => this.dialogOpen.set(false));
  }

  tileTone(product: Product): [string, string] {
    let h = 0;
    for (const ch of product.categoryId || product.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return TILE_TONES[h % TILE_TONES.length];
  }

  /** Days to the nearest best-before date of what is on the shelf (null: not dated). */
  expiryDays(product: Product): number | null {
    const nearest = this.batchSummaries().get(product.id)?.nearestExpiry ?? product.expiryDate ?? null;
    return daysUntilExpiry(nearest);
  }

  /** Product name split around the searched text, so the match can be highlighted. */
  nameParts(name: string): [string, string, string] {
    const q = this.searchQuery().trim();
    if (!q) return [name, '', ''];
    const i = name.toLocaleLowerCase().indexOf(q.toLocaleLowerCase());
    if (i < 0) return [name, '', ''];
    return [name.slice(0, i), name.slice(i, i + q.length), name.slice(i + q.length)];
  }

  private scannerGun = createScannerGunDetector();
  /** Suppresses the global scanner listener while a dialog is open. */
  private dialogOpen = signal(false);

  private readonly persistHeldCartsEffect = effect(() => {
    try {
      localStorage.setItem(HELD_CARTS_STORAGE_KEY, JSON.stringify(this.heldCarts()));
    } catch (err) {
      console.error('Persist held carts error:', err);
    }
  });

  @ViewChild('searchInput') private searchInputRef?: ElementRef<HTMLInputElement>;

  categories = toSignal(this.categoryService.getCategories(), { initialValue: [] });
  /** Dated batches of tracked products (FEFO). Like `sales`, a failed read must not
   *  break the till — the sale then just goes through without batch allocation. */
  private batches = toSignal(this.batchService.getActiveBatches().pipe(catchError(() => of([]))), { initialValue: [] });
  private batchMap = computed(() => batchesByProduct(this.batches()));
  private batchSummaries = computed(() => {
    const out = new Map<string, ProductBatchSummary>();
    for (const [productId, list] of this.batchMap()) out.set(productId, summarizeBatches(list));
    return out;
  });
  /** Recent sales only drive the "most sold first" ordering of categories/products.
   *  A failing read (offline, index still building) must never break the till —
   *  toSignal rethrows errors on read — so it falls back to no ordering. */
  sales = toSignal(this.salesService.getSalesInRange(daysAgo(DEFAULT_RANGE_DAYS)).pipe(catchError(() => of([]))), { initialValue: [] });
  customers = toSignal(this.debtService.getCustomers().pipe(catchError(() => of([]))), { initialValue: [] });
  currentUser = toSignal(this.authService.currentUser$, { initialValue: null });

  /** Price overrides are a manager-level action; cashiers can still give discounts. */
  canEditPrice = computed(() => {
    return roleCan(this.currentUser()?.role, 'pos.priceOverride');
  });

  /** Store's till rules (Settings → General). */
  posPolicy = this.settingsService.posPolicy;

  /** Largest discount this user may give, as % of the ticket: unlimited for roles that
   *  may change prices, the store's limit for everyone else. */
  maxDiscountPercent = computed(() =>
    this.canEditPrice() || this.discountApprover() ? 100 : Math.max(0, Math.min(100, this.posPolicy().cashierMaxDiscountPercent))
  );

  /** Manager who approved a bigger discount on this ticket with their PIN. */
  discountApprover = signal<Approver | null>(null);

  /** The ticket, after `cartDiscount`, sells below cost (only lines with a known cost count). */
  private belowCost(cartDiscount: number): boolean {
    const lines = this.checkoutLines();
    if (!lines.some((l) => (l.costPrice ?? 0) > 0)) return false;
    return calculateCheckout(lines, cartDiscount, { vatRate: this.vatRate(), pricesIncludeVat: this.pricesIncludeVat() }).profit < 0;
  }

  /** Manager PIN for a reason other than the discount limit (approval holds for the ticket). */
  private async requestApproval(reasonKey: string): Promise<boolean> {
    this.dialogOpen.set(true);
    const result = await firstValueFrom(
      this.dialog.open(PinDialogComponent, { width: '380px', data: { mode: 'verify', reason: this.translation.translate(reasonKey) } }).afterClosed()
    );
    this.dialogOpen.set(false);
    if (result && result !== true) {
      this.discountApprover.set(result);
      return true;
    }
    return false;
  }

  /** Asks a manager's PIN; on success the limit is lifted for the rest of the ticket. */
  private async requestDiscountApproval(): Promise<boolean> {
    this.dialogOpen.set(true);
    const result = await firstValueFrom(
      this.dialog
        .open(PinDialogComponent, {
          width: '380px',
          data: { mode: 'verify', reason: `${this.translation.translate('pin.discountReason')}: ${this.posPolicy().cashierMaxDiscountPercent}%` }
        })
        .afterClosed()
    );
    this.dialogOpen.set(false);
    if (result && result !== true) {
      this.discountApprover.set(result);
      return true;
    }
    return false;
  }

  /** Phone / portrait tablet: the ticket is shown as a bottom sheet. */
  cartOpen = signal(false);

  /** Every open shift of this cashier (newest first); more than one means one was left open. */
  openShiftCount = signal(0);

  /** The open shift started on an earlier day, or older shifts are still open. */
  staleShift = computed(() => {
    const shift = this.activeShift();
    if (!shift) return false;
    const opened = shift.openedAt instanceof Date ? shift.openedAt : null;
    return this.openShiftCount() > 1 || (!!opened && opened.toDateString() !== new Date().toDateString());
  });

  /** The shift has been open for more than 24 hours (or older ones are still open):
   *  it must be closed before the next sale, so every day gets its own Z-report. */
  shiftExpired = computed(() => {
    const shift = this.activeShift();
    if (!shift) return false;
    const opened = shift.openedAt instanceof Date ? shift.openedAt.getTime() : NaN;
    return this.openShiftCount() > 1 || (Number.isFinite(opened) && Date.now() - opened > 24 * 3600_000);
  });

  /** Soft enforcement only — checkout is never blocked by a missing shift. */
  activeShift = signal<Shift | undefined>(undefined);
  startingCashInput = signal(0);
  openingShift = signal(false);

  vatRate = this.settingsService.vatRate;
  pricesIncludeVat = this.settingsService.pricesIncludeVat;
  /** This till has a VCR set up and the admin lets receipts go to the tax office. */
  fiscalActive = computed(() => this.fiscal.enabled() && this.settingsService.fiscalPolicy().send);

  /** Cash the drawer should hold now: float + cash sales − cash refunds ± cash movements.
   *  Same formula as the Z-report (computeShiftTotals). */
  drawerCash = toSignal(
    toObservable(this.activeShift).pipe(
      switchMap((shift) =>
        !shift
          ? of(0)
          : // defer: a failing read must never break the till, even if it throws synchronously.
            defer(() =>
              combineLatest([
                this.shiftService.getShiftSales(shift.id),
                this.salesService.getReturnsForShift(shift.id),
                this.cashMovements.getForShift(shift.id)
              ])
            ).pipe(
              map(([sales, returns, movements]) =>
                roundMoney(shift.startingCash + computeShiftTotals(sales, returns, movements).cashDrawerDelta)
              ),
              catchError(() => of(shift.startingCash))
            )
      )
    ),
    { initialValue: 0 }
  );

  /** Only show the retail/wholesale switch when the catalog actually has wholesale prices. */
  anyWholesale = computed(() => this.products().some((p) => hasWholesale(p)));

  /** Quantity of each product already in the ticket — badges on the catalog tiles. */
  cartQty = computed(() => new Map(this.cart().map((i) => [i.productId, i.quantity])));

  totalUnits = computed(() => this.cart().reduce((s, i) => s + i.quantity, 0));

  shownPrice(product: Product): number {
    return tierPrice(product, this.priceTier() === 'wholesale' ? 'wholesale' : 'retail');
  }

  isLow(product: Product): boolean {
    return product.quantity > 0 && product.minQuantity !== undefined && product.quantity <= product.minQuantity;
  }

  expiryOf(product: Product) {
    return this.batchSummaries().get(product.id)?.state ?? expiryState(product.expiryDate);
  }

  /** Only expired stock is left — a cashier may not sell it. A product still dated the
   *  old way (one date on the product, no batches) counts too. */
  private blockedExpired(product: Product): boolean {
    const summary = this.batchSummaries().get(product.id);
    if (summary) return isBlockedExpired(product.quantity, summary);
    return expiryState(product.expiryDate) === 'expired';
  }

  /** Two letters for a tile without a photo — only letters and digits ("Kola (1L)" → "K1", not "K("). */
  initials(name: string): string {
    return name
      .split(/\s+/)
      .map((w) => w.match(/[\p{L}\p{N}]/u)?.[0] ?? '')
      .filter(Boolean)
      .slice(0, 2)
      .join('')
      .toUpperCase();
  }

  /** A line asks for more than is on stock and the store doesn't sell into minus:
   *  the pay button stays off until it is fixed. */
  hasShortage = computed(() => !this.posPolicy().allowNegativeStock && this.cart().some((item) => this.isOverStock(item)));

  setViewMode(mode: 'grid' | 'list') {
    this.viewMode.set(mode);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      /* storage unavailable — keep the in-memory choice */
    }
  }

  private loadViewMode(): 'grid' | 'list' {
    try {
      return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  }

  /** Switches the whole ticket; manually overridden prices are kept as typed. */
  setPriceTier(tier: PriceTier) {
    this.priceTier.set(tier);
    this.cart.update((cart) => cart.map((item) => this.repriced(item)));
  }

  /** Re-applies the tier price to a line (ticket tier or the product's quantity threshold). */
  private repriced(item: CartItem): CartItem {
    if (item.priceOverridden) return item;
    const product = this.productById().get(item.productId) ?? {
      price: item.retailPrice,
      wholesalePrice: item.wholesalePrice,
      wholesaleMinQty: item.wholesaleMinQty
    };
    const tier = resolveTier(product, item.quantity, this.priceTier());
    // Sold in a package with its own price (1 quti = 380 000): that price per unit.
    const packPrice = altUnitUnitPrice(item.altUnits?.find((a) => a.unit === item.selectedUnit));
    return { ...item, tier, price: packPrice ?? tierPrice(product, tier) };
  }

  /** Line price in the unit the line is shown in (a package's price for "quti"). */
  shownLinePrice(item: CartItem): number {
    return roundMoney(item.price * this.unitFactor(item, item.selectedUnit));
  }

  /** Product and package of a barcode printed on a package (quti / blok). */
  private findPackage(code: string): { product: Product; alt: AltUnit } | null {
    for (const product of this.products()) {
      const alt = product.altUnits?.find((a) => a.barcode && a.barcode === code);
      if (alt) return { product, alt };
    }
    return null;
  }

  /** A package scan adds one whole package, at the package's price. */
  private addPackage(product: Product, alt: AltUnit) {
    const existing = this.cart().find((i) => i.productId === product.id);
    if (!existing) {
      this.addToCart(product);
      if (!this.cart().some((i) => i.productId === product.id)) return;
      this.cart.update((cart) =>
        cart.map((i) => (i.productId === product.id ? this.repriced({ ...i, quantity: alt.factor, selectedUnit: alt.unit }) : i))
      );
    } else {
      this.cart.update((cart) =>
        cart.map((i) => (i.productId === product.id ? this.repriced({ ...i, quantity: i.quantity + alt.factor, selectedUnit: alt.unit }) : i))
      );
    }
    this.selectedLineId.set(product.id);
    this.warnIfOverStock(product.id);
  }

  openCashDialog() {
    const shift = this.activeShift();
    if (!shift) return;
    this.dialogOpen.set(true);
    const data: CashMovementDialogData = { expectedCash: this.drawerCash() };
    this.dialog
      .open(CashMovementDialogComponent, { width: '440px', maxWidth: '96vw', data })
      .afterClosed()
      .subscribe((input) => {
        this.dialogOpen.set(false);
        if (!input) return;
        // Checked again against the drawer as it is now (another sale may have changed it).
        const check = input.type === 'out' ? this.shiftService.ensureCash(shift.id, input.amount) : Promise.resolve();
        from(check)
          .pipe(switchMap(() => this.cashMovements.add(shift.id, input)))
          .subscribe({
            next: () => this.toast.success(this.translation.translate('finance.cashMovementSaved')),
            error: (err) => {
              console.error('Cash movement error:', err);
              this.toast.error(insufficientCashMessage(err, (k) => this.translation.translate(k)) ?? this.translation.translate('messages.error'));
            }
          });
      });
  }

  ngOnInit() {
    this.productService.getProducts().subscribe((products) => this.products.set(products));

    this.authService.currentUser$
      .pipe(switchMap((user) => (user ? this.shiftService.getOpenShiftsForUser(user.uid).pipe(catchError(() => of([]))) : of([]))))
      .subscribe((shifts) => {
        this.activeShift.set(shifts[0]);
        this.openShiftCount.set(shifts.length);
      });
  }

  openShiftInline() {
    const user = this.currentUser();
    if (!user || this.startingCashInput() < 0) return;

    this.openingShift.set(true);
    this.shiftService.openShift(user.uid, user.displayName, this.startingCashInput()).subscribe({
      next: () => {
        this.openingShift.set(false);
        this.startingCashInput.set(0);
      },
      error: (err) => {
        console.error('Open shift error:', err);
        this.openingShift.set(false);
        this.toast.error(this.translation.translate((err as Error)?.message === 'SHIFT_ALREADY_OPEN' ? 'shifts.alreadyOpen' : 'shifts.shiftOpenError'));
      }
    });
  }

  // ---------------------------------------------------------------- catalog

  private soldQty = computed(() => {
    const byProduct = new Map<string, number>();
    const byCategory = new Map<string, number>();
    // Only sales before today: the order stays put during the day instead of
    // reshuffling after every sale (cashiers find goods by where they are).
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (const sale of this.sales()) {
      if (sale.createdAt && new Date(sale.createdAt) >= today) continue;
      for (const item of sale.items) {
        byProduct.set(item.productId, (byProduct.get(item.productId) ?? 0) + item.quantity);
        if (item.categoryId) byCategory.set(item.categoryId, (byCategory.get(item.categoryId) ?? 0) + item.quantity);
      }
    }
    return { byProduct, byCategory };
  });

  sortedCategories = computed(() => {
    const counts = this.soldQty().byCategory;
    return this.categories()
      .slice()
      .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0));
  });

  private productById = computed(() => new Map(this.products().map((p) => [p.id, p])));

  /** Names used by more than one product: their tiles also show the SKU / barcode. */
  sameName = computed(() => {
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const p of this.products()) {
      const key = p.name.trim().toLowerCase();
      if (seen.has(key)) dup.add(key);
      else seen.add(key);
    }
    return dup;
  });

  /** Normalised search text per product, built once per catalogue change instead of on
   *  every keystroke (transliterating thousands of names per key made typing lag). */
  private searchIndex = computed(() =>
    this.products().map((p) => ({
      product: p,
      text: [p.name, variantLabel(p), p.sku ?? '', ...(p.searchKeywords ?? [])].map((t) => normalizeForSearch(t)).join('\u0000'),
      barcode: (p.barcode ?? '').toLowerCase()
    }))
  );

  displayedProducts = computed(() => {
    const query = this.searchQuery().trim();
    if (query) {
      // Cross-script (Latin/Cyrillic) name match; barcode stays a plain substring match.
      const normalizedQuery = normalizeForSearch(query);
      const barcodeQuery = query.toLowerCase();
      const hits: Product[] = [];
      for (const entry of this.searchIndex()) {
        if (entry.text.includes(normalizedQuery) || entry.barcode.includes(barcodeQuery)) {
          hits.push(entry.product);
          // Enough to choose from; drawing hundreds of tiles slows a tablet down.
          if (hits.length >= SEARCH_LIMIT) break;
        }
      }
      return hits;
    }
    const categoryId = this.selectedCategoryId();
    const list = categoryId ? this.products().filter((p) => p.categoryId === categoryId) : this.products();
    const counts = this.soldQty().byProduct;
    // Pinned favourites first, then best sellers, then by name (a stable order).
    return list
      .slice()
      .sort(
        (a, b) =>
          Number(!!b.posPinned) - Number(!!a.posPinned) ||
          (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) ||
          a.name.localeCompare(b.name)
      )
      .slice(0, categoryId ? undefined : BROWSE_LIMIT);
  });

  selectCategory(id: string | null) {
    this.selectedCategoryId.set(id);
    this.searchQuery.set('');
  }

  // ---------------------------------------------------------------- cart

  addToCart(product: Product, allowExpired = false) {
    const existing = this.cart().find((item) => item.productId === product.id);
    // Nothing on stock: not sold unless the store allows selling into minus.
    if (!existing && product.quantity <= 0 && !this.posPolicy().allowNegativeStock) {
      this.toast.error(`${product.name}: ${this.translation.translate('pos.outOfStock')}`);
      return;
    }
    if (!existing && !allowExpired && this.posPolicy().blockExpired && this.blockedExpired(product)) {
      if (!this.canEditPrice()) {
        this.toast.error(`${product.name}: ${this.translation.translate('pos.expiredBlocked')}`);
        return;
      }
      this.dialog
        .open(ConfirmDialogComponent, { data: { titleKey: 'pos.sellExpiredTitle', messageKey: 'pos.sellExpiredConfirm' } })
        .afterClosed()
        .subscribe((ok) => {
          if (ok) this.addToCart(product, true);
        });
      return;
    }
    if (existing) {
      // Scans/repeat clicks always add 1 primary unit, whatever unit the line displays.
      this.setLineQuantity(product.id, existing.quantity + 1);
    } else {
      const tier = resolveTier(product, 1, this.priceTier());
      this.cart.update((cart) => [
        ...cart,
        {
          productId: product.id,
          productName: this.productDisplayName(product),
          categoryId: product.categoryId,
          quantity: 1,
          price: tierPrice(product, tier),
          retailPrice: product.price,
          wholesalePrice: product.wholesalePrice ?? undefined,
          wholesaleMinQty: product.wholesaleMinQty ?? undefined,
          tier,
          costPrice: product.cost,
          discount: 0,
          unit: product.unit,
          altUnits: product.altUnits,
          selectedUnit: product.unit,
          ...(allowExpired ? { allowExpired: true } : {}),
          ...(product.markingRequired ? { markingRequired: true, markingCodes: [] } : {})
        }
      ]);
      const exp = this.expiryOf(product);
      if (exp === 'expired' && !allowExpired) {
        this.toast.error(`${product.name}: ${this.translation.translate('expiry.expiredWarning')}`);
      }
    }
    this.selectedLineId.set(product.id);
    this.warnIfOverStock(product.id);
  }

  readonly variantLabel = variantLabel;

  productDisplayName(product: Product): string {
    const variant = variantLabel(product);
    return variant ? `${product.name} — ${variant}` : product.name;
  }

  /** Store rule (Settings): a cashier deleting a scanned line needs a manager's PIN —
   *  once per ticket; roles that may change prices never need it. */
  private async lineRemovalAllowed(): Promise<boolean> {
    if (!this.posPolicy().lineDeletePin || this.canEditPrice() || this.discountApprover()) return true;
    this.dialogOpen.set(true);
    const result = await firstValueFrom(
      this.dialog.open(PinDialogComponent, { width: '380px', data: { mode: 'verify', reason: this.translation.translate('pin.lineDeleteReason') } }).afterClosed()
    );
    this.dialogOpen.set(false);
    if (result && result !== true) {
      this.discountApprover.set(result);
      return true;
    }
    return false;
  }

  removeFromCart(productId: string) {
    if (this.posPolicy().lineDeletePin && !this.canEditPrice() && !this.discountApprover()) {
      void this.lineRemovalAllowed().then((ok) => ok && this.removeLine(productId));
      return;
    }
    this.removeLine(productId);
  }

  private removeLine(productId: string) {
    this.cart.update((cart) => cart.filter((item) => item.productId !== productId));
    if (this.selectedLineId() === productId) {
      const last = this.cart().at(-1);
      this.selectedLineId.set(last?.productId ?? null);
    }
  }

  /** Immutable line update — every cart mutation goes through here so computed
   *  totals always see a fresh array and fresh line objects. */
  private patchLine(productId: string, patch: Partial<CartItem>) {
    this.cart.update((cart) => cart.map((item) => (item.productId === productId ? { ...item, ...patch } : item)));
  }

  /** Stock left for a product (primary unit), or null if the product is unknown. */
  stockOf(productId: string): number | null {
    return this.productById().get(productId)?.quantity ?? null;
  }

  isOverStock(item: CartItem): boolean {
    const stock = this.stockOf(item.productId);
    return stock !== null && item.quantity > stock;
  }

  private warnIfOverStock(productId: string) {
    const item = this.cart().find((i) => i.productId === productId);
    if (item && this.isOverStock(item)) {
      this.toast.error(
        `${item.productName}: ${this.translation.translate('pos.notEnoughStock')} (${this.stockOf(productId)})`
      );
    }
  }

  private unitFactor(item: CartItem, unit: string | undefined): number {
    if (!unit || unit === item.unit) return 1;
    return item.altUnits?.find((a) => a.unit === unit)?.factor ?? 1;
  }

  cartLineUnitOptions(item: CartItem): { unit: string; factor: number }[] {
    const options: { unit: string; factor: number }[] = [];
    if (item.unit) options.push({ unit: item.unit, factor: 1 });
    if (item.altUnits) options.push(...item.altUnits);
    return options;
  }

  /** `enteredQty` is in the line's currently displayed unit; stored canonically in the primary unit. */
  updateQuantity(productId: string, enteredQty: number) {
    const item = this.cart().find((i) => i.productId === productId);
    if (!item || !(enteredQty > 0)) return;
    this.setLineQuantity(productId, enteredQty * this.unitFactor(item, item.selectedUnit));
    this.warnIfOverStock(productId);
  }

  /** Quantity change in primary units; re-evaluates the wholesale threshold. */
  private setLineQuantity(productId: string, quantity: number) {
    this.cart.update((cart) =>
      cart.map((item) => {
        if (item.productId !== productId) return item;
        // Fewer units than scanned codes: drop the last scanned ones.
        const codes = item.markingCodes && item.markingCodes.length > quantity ? item.markingCodes.slice(0, Math.max(0, Math.floor(quantity))) : item.markingCodes;
        return this.repriced({ ...item, quantity, ...(codes ? { markingCodes: codes } : {}) });
      })
    );
  }

  /** +1 / −1 in the displayed unit. Dropping below one unit removes the line. */
  stepQuantity(productId: string, direction: 1 | -1) {
    const item = this.cart().find((i) => i.productId === productId);
    if (!item) return;
    const next = this.cartLineDisplayQty(item) + direction;
    if (next <= 0) {
      this.removeFromCart(productId);
      return;
    }
    this.updateQuantity(productId, next);
  }

  cartLineDisplayQty(item: CartItem): number {
    const factor = this.unitFactor(item, item.selectedUnit);
    return Math.round((item.quantity / factor) * 1000) / 1000;
  }

  cartLineUnitLabel(item: CartItem): string {
    return item.selectedUnit ?? item.unit ?? '';
  }

  /** Fixed units are translated; free-text alt units (e.g. "karobka") are shown as typed. */
  unitDisplayLabel(unit: string | undefined): string {
    if (!unit) return '';
    // Fixed units and known codes (e.g. "pcs" from an import) are translated; free-text
    // alt units ("karobka") have no translation and are shown as typed.
    const key = 'units.' + unit;
    const label = this.translation.translate(key);
    return (PRODUCT_UNITS as readonly string[]).includes(unit) || label !== key ? label : unit;
  }

  setCartLineUnit(productId: string, unit: string) {
    this.cart.update((cart) => cart.map((i) => (i.productId === productId ? this.repriced({ ...i, selectedUnit: unit }) : i)));
  }

  updatePrice(productId: string, price: number) {
    if (!this.canEditPrice() || !(price > 0)) return;
    const item = this.cart().find((i) => i.productId === productId);
    if (!item) return;
    // Typing the tier price back clears the override, so the tier logic resumes.
    const overridden = price !== item.retailPrice && price !== item.wholesalePrice;
    this.patchLine(productId, { price, priceOverridden: overridden || undefined });
  }

  updateLineDiscount(productId: string, discount: number) {
    const item = this.cart().find((i) => i.productId === productId);
    if (!item) return;
    const gross = item.quantity * item.price;
    const limit = roundMoney((gross * this.maxDiscountPercent()) / 100);
    if ((discount || 0) > limit + 0.005) {
      // Over the cashier's limit: a manager's PIN lets it through, otherwise it is capped.
      this.toast.error(`${this.translation.translate('pos.discountLimit')}: ${this.maxDiscountPercent()}%`);
      void this.requestDiscountApproval().then((ok) => {
        if (ok) this.patchLine(productId, { discount: Math.max(0, Math.min(discount || 0, gross)) });
      });
    }
    this.patchLine(productId, { discount: Math.max(0, Math.min(discount || 0, gross, limit)) });
  }

  /** The ticket's discounts (lines + whole ticket) stay within the user's limit. */
  private discountWithinLimit(cartDiscount: number): boolean {
    const gross = this.cart().reduce((s, i) => s + i.quantity * i.price, 0);
    const given = this.cart().reduce((s, i) => s + (i.discount ?? 0), 0) + (cartDiscount || 0);
    return given <= roundMoney((gross * this.maxDiscountPercent()) / 100) + 0.005;
  }

  // ---------------------------------------------------------------- totals

  private checkoutLines = computed<CheckoutLineInput[]>(() =>
    this.cart().map((item) => ({
      quantity: item.quantity,
      price: item.price,
      lineDiscount: item.discount,
      costPrice: item.costPrice
    }))
  );

  /** Cart totals before the cart-level discount (that one is entered at payment). */
  summary = computed(() =>
    calculateCheckout(this.checkoutLines(), 0, { vatRate: this.vatRate(), pricesIncludeVat: this.pricesIncludeVat() })
  );

  lineTotal(index: number): number {
    return this.summary().lines[index]?.total ?? 0;
  }

  itemCount = computed(() => this.cart().length);

  // ---------------------------------------------------------------- checkout

  openPaymentDialog() {
    if (this.cart().length === 0 || this.submitting()) return;

    if (this.shiftExpired()) {
      this.toast.error(this.translation.translate('shifts.expiredBlock'));
      return;
    }

    const missing = this.cart().find((item) => !this.productById().has(item.productId));
    if (missing) {
      this.toast.error(`${missing.productName}: ${this.translation.translate('pos.productRemoved')}`);
      return;
    }

    if (!this.posPolicy().allowNegativeStock) {
      const short = this.cart().find((item) => this.isOverStock(item));
      if (short) {
        this.selectedLineId.set(short.productId);
        this.toast.error(`${short.productName}: ${this.translation.translate('pos.notEnoughStock')} (${this.stockOf(short.productId)})`);
        return;
      }
    }

    const unmarked = this.cart().find((item) => this.missingMarkingCodes(item) > 0);
    if (unmarked) {
      this.selectedLineId.set(unmarked.productId);
      this.toast.error(
        `${unmarked.productName}: ${this.translation.translate('marking.scanEachUnit')} (${this.missingMarkingCodes(unmarked)})`
      );
      return;
    }

    const data: PosPaymentDialogData = {
      lines: this.checkoutLines(),
      vat: { vatRate: this.vatRate(), pricesIncludeVat: this.pricesIncludeVat() },
      customers: this.customers(),
      fiscal: this.fiscalActive(),
      showProfit: roleCan(this.currentUser()?.role, 'products.viewCost')
    };

    this.dialogOpen.set(true);
    this.dialog
      .open(PosPaymentDialogComponent, { width: '560px', maxWidth: '96vw', data, autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe((result: PosPaymentDialogResult | undefined) => {
        this.dialogOpen.set(false);
        if (result) this.completeSale(result);
      });
  }

  /** Never leaves the till locked: whatever goes wrong while building or saving the
   *  sale, `submitting` is reset and the cart stays so the cashier can retry. */
  private completeSale(payment: PosPaymentDialogResult) {
    if (!this.discountWithinLimit(payment.discount)) {
      void this.requestDiscountApproval().then((ok) => {
        if (ok) this.completeSale(payment);
        else this.toast.error(`${this.translation.translate('pos.discountLimit')}: ${this.maxDiscountPercent()}%`);
      });
      return;
    }
    // Below cost (discount past the margin): a cashier needs a manager's PIN, like a
    // big discount — the dialog has already shown the warning to everyone.
    if (this.belowCost(payment.discount) && !this.canEditPrice() && !this.discountApprover()) {
      void this.requestApproval('pin.belowCostReason').then((ok) => {
        if (ok) this.completeSale(payment);
        else this.toast.error(this.translation.translate('pos.belowCostWarn'));
      });
      return;
    }
    this.submitting.set(true);
    try {
      this.saveSale(payment);
    } catch (err) {
      this.saleFailed(err);
    }
  }

  private saleFailed(err: unknown) {
    console.error('Create sale error:', err);
    this.submitting.set(false);
    this.toast.error(this.translation.translate('pos.saleError'));
  }

  private saveSale(payment: PosPaymentDialogResult) {

    const cart = this.cart();
    const checkout = calculateCheckout(this.checkoutLines(), payment.discount, {
      vatRate: this.vatRate(),
      pricesIncludeVat: this.pricesIncludeVat()
    });
    const split = splitPayment(checkout.total, payment.cashTendered, payment.cardAmount);

    const items: SaleItem[] = cart.map((item, i) => {
      const line = checkout.lines[i];
      // Tracked goods leave from the batch that expires first (FEFO); the slices
      // are stored on the line so a return can put them back.
      const batches = this.batchMap().get(item.productId);
      const allocations = batches?.length ? allocateFefo(batches, item.quantity, { allowExpired: item.allowExpired }).allocations : [];
      return {
        ...(allocations.length ? { batches: allocations } : {}),
        productId: item.productId,
        productName: item.productName,
        categoryId: item.categoryId,
        quantity: item.quantity,
        ...(item.unit ? { unit: item.unit } : {}),
        price: item.price,
        ...(item.tier === 'wholesale' ? { priceTier: 'wholesale' as const } : {}),
        total: line.gross - line.lineDiscount,
        ...(line.lineDiscount > 0 ? { discount: line.lineDiscount } : {}),
        finalTotal: line.total,
        itemCostPrice: item.costPrice ?? 0,
        netProfit: line.profit,
        ...(item.markingCodes?.length ? { markingCodes: item.markingCodes } : {})
      };
    });

    const paymentMethod: PaymentMethod = split.card > 0 && split.cash > 0 ? 'mixed' : split.card > 0 ? 'card' : 'cash';
    const shift = this.activeShift();
    const user = this.currentUser();
    let receiptNo = generateReceiptNo();

    const sale: Omit<Sale, 'id' | 'createdAt'> = {
      receiptNo,
      items,
      subtotal: checkout.subtotal,
      tax: checkout.vat,
      vatIncluded: this.pricesIncludeVat(),
      total: checkout.total,
      paymentMethod,
      paidAmount: split.paid,
      change: split.change,
      cashAmount: split.cash,
      cardAmount: split.card,
      ...(checkout.cartDiscount > 0 ? { discount: checkout.cartDiscount } : {}),
      ...(shift ? { shiftId: shift.id } : {}),
      ...(user ? { cashierId: user.uid, cashierName: user.displayName } : {}),
      ...(this.discountApprover() ? { discountApprovedBy: this.discountApprover()! } : {}),
      totalNetProfit: checkout.profit
    };

    let debt: SaleDebtInput | undefined;
    if (split.debt > 0) {
      debt = payment.isNewCustomer
        ? { amount: split.debt, newCustomer: { name: payment.customerName ?? '', phone: payment.customerPhone ?? '' } }
        : { amount: split.debt, customerId: payment.customerId };
    }

    const save = (fiscal?: FiscalReceipt, fiscalSkipped?: string, fiscalLines?: FiscalLine[]) =>
      this.salesService
        .createSale(
          { ...sale, receiptNo, ...(fiscal ? { fiscal } : {}), ...(fiscalSkipped ? { fiscalSkipped } : {}) },
          debt && fiscalLines ? { ...debt, fiscalLines } : debt
        )
        .subscribe({
          next: (saleId) => {
            this.pendingFiscal = null;
            this.submitting.set(false);
            this.clearCart();
            this.showSuccess({ saleId, receiptNo, total: checkout.total, change: split.change, debt: split.debt, fiscal: !!fiscal });
          },
          error: (err) => this.saleFailed(err)
        });

    if (!this.fiscalActive()) {
      save();
      return;
    }
    // Debt (qarz) sale: the goods go on a sale receipt now with only the money taken now;
    // every later repayment gets a credit receipt. The admin can switch this off.
    const onDebt = split.debt > 0;
    if (onDebt && !this.settingsService.fiscalPolicy().sendDebt) {
      save(undefined, 'debt');
      return;
    }
    // The fiscal receipt comes first: if the tax side refuses, nothing is saved and the
    // cart stays, so the cashier can fix it (or retry) without a sale "half done".
    const vatFactor = this.pricesIncludeVat() ? 1 : 1 + this.vatRate();
    const lines: FiscalLineInput[] = cart.map((item, i) => {
      const line = checkout.lines[i];
      const product = this.productById().get(item.productId);
      return {
        productId: item.productId,
        name: item.productName,
        barcode: product?.barcode,
        mxikCode: product?.mxikCode,
        packageCode: product?.packageCode,
        unit: item.unit,
        quantity: item.quantity,
        paid: line.total,
        discount: (line.lineDiscount + line.cartDiscountShare) * vatFactor,
        markingCodes: item.markingCodes
      };
    });
    const problems = fiscalProblems(lines);
    if (problems.length > 0) {
      this.submitting.set(false);
      this.toast.error(`${problems[0].name}: ${this.translation.translate(problems[0].key)}`);
      return;
    }
    const fiscalLines = toFiscalLines(lines, this.vatRate());
    const fiscalPayment = onDebt
      ? { cardTiyin: toTiyin(split.card), cashTiyin: toTiyin(split.cash) }
      : { cardTiyin: toTiyin(split.card), ...(payment.paymentId ? { paymentId: payment.paymentId } : {}) };
    // A retry of the same sale keeps its code: the receipt may already exist even though
    // the answer never came, and a new code would issue a second one.
    const key = JSON.stringify({ lines: fiscalLines, payment: fiscalPayment });
    if (this.pendingFiscal?.key !== key) this.pendingFiscal = { key, code: receiptNo };
    const attempt = this.pendingFiscal;
    receiptNo = attempt.code;
    if (attempt.receipt) {
      save(attempt.receipt, undefined, onDebt ? fiscalLines : undefined);
      return;
    }
    this.fiscal
      .sale({
        code: attempt.code,
        lines: fiscalLines,
        payment: fiscalPayment,
        cashierName: user?.displayName,
        sessionCode: shift?.id
      })
      .then(
        (receipt) => {
          attempt.receipt = receipt;
          save(receipt, undefined, onDebt ? fiscalLines : undefined);
        },
        (err: Error) => {
          console.error('Fiscal receipt error:', err);
          this.submitting.set(false);
          this.toast.error(`${this.translation.translate('fiscal.saleFailed')}: ${fiscalErrorText(err, (k) => this.translation.translate(k))}`);
        }
      );
  }

  private showSuccess(data: PosSuccessDialogData) {
    this.dialogOpen.set(true);
    this.dialog
      .open(PosSuccessDialogComponent, { width: '420px', maxWidth: '96vw', data })
      .afterClosed()
      .subscribe((action: 'print' | undefined) => {
        this.dialogOpen.set(false);
        if (action === 'print') {
          window.open(this.router.serializeUrl(this.router.createUrlTree(['/sales', data.saleId, 'receipt'])), '_blank');
        }
        this.searchInputRef?.nativeElement.focus();
      });
  }

  // ---------------------------------------------------------------- keyboard

  /**
   * Global capture for a USB/Bluetooth barcode scanner, which types digits far
   * faster than a human and ends with Enter — works wherever focus is.
   */
  @HostListener('window:keydown', ['$event'])
  onGlobalKeydown(event: KeyboardEvent) {
    if (this.dialogOpen()) return;

    const inSearch = document.activeElement === this.searchInputRef?.nativeElement;
    // Any text field (search, starting cash, a line's quantity…): fast typing there is
    // typing, so its keys are never swallowed — that left "1" of a typed "100000" and
    // only the first letter of "sement". Outside fields a scan must not leak anywhere.
    const typing = this.isTypingTarget();
    const code = this.scannerGun.handleKey(event);
    if (this.scannerGun.wasPartOfBurst() && !typing) {
      event.preventDefault();
    }
    // In the search box a burst is a scan only if it is a known code; in other fields never.
    const known = (c: string) =>
      !!parseMarkingCode(c) || this.products().some((p) => p.barcode === c || p.sku === c) || !!this.findPackage(c);
    const isScan = !!code && (!typing || (inSearch && known(code)));
    if (code && isScan) {
      event.preventDefault();
      if (inSearch) this.searchQuery.set('');
      else this.cleanupLeakedCharacter(code);
      // The scan's first digit may have reached the keypad before the burst was detected.
      this.numpadFresh.set(true);
      this.numpadText.set('');
      this.addProductByBarcode(code);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      // Phone / portrait tablet: Esc first closes the open cart sheet.
      if (this.cartOpen()) this.cartOpen.set(false);
      else this.searchQuery.set('');
      return;
    }

    // Function keys never collide with typing, so they work from inside the search box too.
    if (event.key === 'F2') {
      event.preventDefault();
      this.searchInputRef?.nativeElement.focus();
      return;
    }
    if (event.key === 'F4') {
      event.preventDefault();
      this.openPaymentDialog();
      return;
    }
    if (event.key === 'F8') {
      event.preventDefault();
      this.confirmClearCart();
      return;
    }
    if (event.key === 'F9') {
      event.preventDefault();
      this.holdCart();
      return;
    }
    if (event.key === 'F7' && this.anyWholesale()) {
      event.preventDefault();
      this.setPriceTier(this.priceTier() === 'wholesale' ? 'retail' : 'wholesale');
      return;
    }

    const inSearchBox = document.activeElement === this.searchInputRef?.nativeElement;

    if (event.key === 'Enter') {
      // A number typed on the physical keyboard for the selected line: Enter applies it.
      if (!this.isTypingTarget() && this.showNumpad() && this.selectedLine() && !this.numpadFresh()) {
        event.preventDefault();
        this.commitNumpad();
        return;
      }
      if (inSearchBox && this.searchQuery().trim()) {
        // Enter in a non-empty search adds an exact barcode match, or the only result.
        const results = this.displayedProducts();
        const exact = results.find((p) => p.barcode === this.searchQuery().trim());
        const pick = exact ?? (results.length === 1 ? results[0] : undefined);
        const pack = pick ? null : this.findPackage(this.searchQuery().trim());
        if (pack) {
          event.preventDefault();
          this.addPackage(pack.product, pack.alt);
          this.searchQuery.set('');
          return;
        }
        if (pick) {
          event.preventDefault();
          this.addToCart(pick);
          this.searchQuery.set('');
          // Digits typed next set the quantity on the keypad, not a new search (F2 or a letter goes back).
          if (this.showNumpad()) this.searchInputRef?.nativeElement.blur();
        }
        return;
      }
      if ((!this.isTypingTarget() || inSearchBox) && this.cart().length > 0) {
        event.preventDefault();
        this.openPaymentDialog();
      }
      return;
    }

    if (this.isTypingTarget()) return;

    const selected = this.selectedLineId();
    // Physical keyboard (top row or numpad) types into the on-screen keypad: quantity,
    // price or discount of the selected line, like the keys on the screen.
    if (selected && this.showNumpad() && !event.ctrlKey && !event.metaKey && !event.altKey && !this.scannerGun.wasPartOfBurst()) {
      const key = event.key === 'Backspace' ? '⌫' : event.key === ',' || event.key === '.' ? event.key : /^\d$/.test(event.key) ? event.key : null;
      if (key) {
        event.preventDefault();
        this.onNumpadInput(applyNumpadKey(this.numpadFresh() ? '' : this.numpadText(), key, { decimal: true }));
        return;
      }
    }
    if (selected && (event.key === '+' || event.key === '-')) {
      event.preventDefault();
      this.stepQuantity(selected, event.key === '+' ? 1 : -1);
      return;
    }

    if (event.key === 'Delete') {
      event.preventDefault();
      if (selected) this.removeFromCart(selected);
      else this.confirmClearCart();
      return;
    }

    // Anything else typed on the physical keyboard goes to the search box, wherever
    // focus was left (e.g. on a product tile). Focusing during keydown lets the
    // browser put the character into the box.
    if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && !isKeyboardEntryTarget(document.activeElement)) {
      this.searchInputRef?.nativeElement.focus();
    }
  }

  private isTypingTarget(): boolean {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
  }

  async confirmClearCart() {
    if (this.cart().length === 0) return;
    if (!(await this.lineRemovalAllowed())) return;

    this.dialogOpen.set(true);
    this.dialog
      .open(ConfirmDialogComponent, { data: { titleKey: 'pos.clearCart', messageKey: 'pos.clearCartConfirm', confirmKey: 'pos.clearCartButton' } })
      .afterClosed()
      .subscribe((confirmed) => {
        this.dialogOpen.set(false);
        if (confirmed) this.clearCart();
      });
  }

  /** Best-effort: strip a single leaked leading digit from the focused field after a scan. */
  private cleanupLeakedCharacter(code: string) {
    const el = document.activeElement;
    if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return;
    const leaked = code[0];
    if (leaked && el.value.length > 0 && el.value.endsWith(leaked)) {
      el.value = el.value.slice(0, -1);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  async openScannerDialog() {
    this.dialogOpen.set(true);
    const { BarcodeScannerDialogComponent } = await import(
      '../shared/components/barcode-scanner-dialog/barcode-scanner-dialog.component'
    );
    this.dialog
      .open(BarcodeScannerDialogComponent, { width: '420px' })
      .afterClosed()
      .subscribe((code: string | undefined) => {
        this.dialogOpen.set(false);
        if (code) this.addProductByBarcode(code);
      });
  }

  private addProductByBarcode(barcode: string) {
    const marking = parseMarkingCode(barcode);
    if (marking) {
      this.addMarkedUnit(marking.gtin, marking.code);
      return;
    }
    const product = this.products().find((p) => p.barcode === barcode) ?? this.products().find((p) => p.sku === barcode);
    const pack = product ? null : this.findPackage(barcode);
    if (product) {
      this.addToCart(product);
      this.searchQuery.set('');
    } else if (pack) {
      this.addPackage(pack.product, pack.alt);
      this.searchQuery.set('');
    } else {
      this.toast.error(this.translation.translate('pos.scanNotFound'));
    }
  }

  /** How many units of a marked line still need their code scanned. */
  missingMarkingCodes(item: CartItem): number {
    if (!item.markingRequired) return 0;
    return Math.max(0, Math.ceil(item.quantity) - (item.markingCodes?.length ?? 0));
  }

  /**
   * A Data Matrix (Asl belgisi) scan: finds the product by the code's GTIN, adds one unit
   * and keeps the code on the line. The same pack can't be scanned twice. A product
   * that wasn't flagged yet is flagged now, so it is never sold without a code again.
   */
  private addMarkedUnit(gtin: string, code: string) {
    if (this.cart().some((i) => i.markingCodes?.includes(code))) {
      this.toast.error(this.translation.translate('marking.alreadyScanned'));
      return;
    }
    const product = this.products().find((p) => barcodeMatchesGtin(p.barcode, gtin));
    if (!product) {
      this.toast.error(`${this.translation.translate('marking.productNotFound')} (GTIN ${gtin})`);
      return;
    }
    const line = this.cart().find((i) => i.productId === product.id);
    // A line that already has units waiting for codes takes this code without growing.
    if (line && this.missingMarkingCodes(line) > 0) {
      this.cart.update((cart) => cart.map((i) => (i.productId === product.id ? { ...i, markingCodes: [...(i.markingCodes ?? []), code] } : i)));
      this.selectedLineId.set(product.id);
    } else {
      this.addToCart(product);
      this.cart.update((cart) =>
        cart.map((i) => (i.productId === product.id ? { ...i, markingRequired: true, markingCodes: [...(i.markingCodes ?? []), code] } : i))
      );
    }
    this.searchQuery.set('');
    if (!product.markingRequired) {
      // Best effort: cashiers may not edit products; the line is flagged either way.
      this.productService.updateProduct(product.id, { markingRequired: true }).subscribe({ error: () => undefined });
    }
  }

  clearCart() {
    this.cart.set([]);
    this.selectedLineId.set(null);
    // A "%" or price mode left from the last ticket would turn the next typed quantity into a discount.
    this.numpadMode.set('qty');
    this.cartOpen.set(false);
    this.discountApprover.set(null);
    this.searchQuery.set('');
    this.priceTier.set('retail');
  }

  // ---------------------------------------------------------------- held carts

  heldCartItemCount(held: HeldCart): number {
    return held.items.length;
  }

  holdCart() {
    if (this.cart().length === 0) return;

    // Named automatically ("21:15 · 3 pozitsiya · 265 000") — no prompt in the cashier's way.
    const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const total = Math.round(this.summary().total).toLocaleString('ru-RU').replace(/\u00a0/g, ' ');
    const label = `${time} · ${this.cart().length} ${this.translation.translate('pos.positions')} · ${total}`;
    const held: HeldCart = { id: crypto.randomUUID(), label, items: this.cart(), createdAt: new Date() };

    this.heldCarts.update((carts) => [...carts, held]);
    this.clearCart();
  }

  /** Confirms first when the active cart is non-empty, so resuming never discards work silently. */
  resumeCart(id: string) {
    const held = this.heldCarts().find((h) => h.id === id);
    if (!held) return;

    if (this.cart().length === 0) {
      this.applyResumedCart(held);
      return;
    }

    this.dialogOpen.set(true);
    this.dialog
      .open(ConfirmDialogComponent, { data: { titleKey: 'pos.resumeCart', messageKey: 'pos.resumeCartConfirm' } })
      .afterClosed()
      .subscribe((confirmed) => {
        this.dialogOpen.set(false);
        if (confirmed) this.applyResumedCart(held);
      });
  }

  private applyResumedCart(held: HeldCart) {
    this.cart.set(held.items.map((item) => ({ ...item })));
    this.selectedLineId.set(held.items.at(-1)?.productId ?? null);
    this.heldCarts.update((carts) => carts.filter((h) => h.id !== held.id));
  }

  discardHeldCart(id: string) {
    this.dialogOpen.set(true);
    this.dialog
      .open(ConfirmDialogComponent, {
        data: { titleKey: 'pos.discardHeldCart', messageKey: 'pos.discardHeldCartConfirm' }
      })
      .afterClosed()
      .subscribe((confirmed) => {
        this.dialogOpen.set(false);
        if (confirmed) this.heldCarts.update((carts) => carts.filter((h) => h.id !== id));
      });
  }

  private loadHeldCartsFromStorage(): HeldCart[] {
    try {
      const raw = localStorage.getItem(HELD_CARTS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as HeldCart[];
      return parsed.map((held) => ({ ...held, createdAt: new Date(held.createdAt) }));
    } catch (err) {
      console.error('Load held carts error:', err);
      return [];
    }
  }
}

const HELD_CARTS_STORAGE_KEY = 'markethisob_pos_held_carts';

interface CartItem {
  productId: string;
  productName: string;
  categoryId: string;
  /** Always in the product's PRIMARY unit, whatever unit the cashier types in. */
  quantity: number;
  /** Unit price charged on this line (tier price or a manual override). */
  price: number;
  /** Shelf (retail) and wholesale price snapshotted at add time, for tier switching. */
  retailPrice: number;
  wholesalePrice?: number;
  wholesaleMinQty?: number;
  tier?: PriceTier;
  /** Set when a manager typed a price by hand; tier changes then leave it alone. */
  priceOverridden?: boolean;
  /** Per-unit cost snapshotted at add time; only used for profit. */
  costPrice: number;
  /** Per-line discount, absolute currency. */
  discount?: number;
  unit?: string;
  altUnits?: AltUnit[];
  /** Display-only: which unit the quantity input currently shows. */
  selectedUnit?: string;
  /** A manager confirmed selling expired stock on this line. */
  allowExpired?: boolean;
  /** The product needs one scanned marking code per unit (Asl belgisi). */
  markingRequired?: boolean;
  /** Marking codes scanned for this line, one per unit. */
  markingCodes?: string[];
}

interface HeldCart {
  id: string;
  label: string;
  items: CartItem[];
  createdAt: Date;
}
