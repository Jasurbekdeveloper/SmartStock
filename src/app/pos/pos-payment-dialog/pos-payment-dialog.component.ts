import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { of, switchMap } from 'rxjs';
import { MatDialog, MatDialogModule, MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { FiscalService, PaymentSystem } from '../../core/services/fiscal.service';
import { FiscalPaymentDialogComponent, FiscalPaymentDialogData } from '../fiscal-payment-dialog/fiscal-payment-dialog.component';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatIconModule } from '@angular/material/icon';
import { Customer, DebtService } from '../../core/services/debt.service';
import { CurrencyDisplayPipe } from '../../core/pipes/currency-display.pipe';
import { formatNumber } from '../../core/utils/format-number';
import { normalizeForSearch } from '../../core/utils/uzbek-transliteration';
import {
  CheckoutLineInput,
  DiscountMode,
  VatOptions,
  calculateCheckout,
  resolveDiscount,
  splitPayment
} from '../../core/utils/pos-math';
import { NumericInputDirective } from '../../shared/directives/numeric-input.directive';
import { NumpadComponent } from '../../shared/components/numpad/numpad.component';

type PadTarget = 'cash' | 'card' | 'discount';

export interface PosPaymentDialogData {
  lines: CheckoutLineInput[];
  vat: VatOptions;
  customers: Customer[];
  /** Receipts go to the tax office from this till: offers Click / Payme / Uzum via the register. */
  fiscal?: boolean;
  /** The user may see cost/profit figures (the loss amount is shown to them only). */
  showProfit?: boolean;
}

export interface PosPaymentDialogResult {
  /** Absolute cart-level discount. */
  discount: number;
  cashTendered: number;
  cardAmount: number;
  isNewCustomer: boolean;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  /** Paid through the virtual cash register (Click / Payme / Uzum / terminal): its payment id. */
  paymentId?: string;
}

type Tender = 'cash' | 'card' | 'mixed' | 'debt';

@Component({
  selector: 'app-pos-payment-dialog',
  standalone: true,
  imports: [NumericInputDirective, NumpadComponent, 
    CommonModule,
    FormsModule,
    TranslateModule,
    CurrencyDisplayPipe,
    MatDialogModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatIconModule
  ],
  templateUrl: './pos-payment-dialog.component.html',
  styleUrl: './pos-payment-dialog.component.css'
})
export class PosPaymentDialogComponent {
  dialogRef = inject(MatDialogRef<PosPaymentDialogComponent, PosPaymentDialogResult>);
  data = inject<PosPaymentDialogData>(MAT_DIALOG_DATA);
  private debtService = inject(DebtService);
  private translateService = inject(TranslateService);
  private fiscal = inject(FiscalService);
  private dialog = inject(MatDialog);

  /** Click Pass, Payme Go, Uzum… switched on in this till's virtual cash register. */
  paymentSystems = signal<PaymentSystem[]>([]);


  /** Charges the whole total through a payment system, then finishes the sale. */
  payWith(system: PaymentSystem) {
    if (!this.canSubmit() || this.total() <= 0) return;
    this.dialog
      .open<FiscalPaymentDialogComponent, FiscalPaymentDialogData, string>(FiscalPaymentDialogComponent, {
        data: { system, amount: this.total() },
        disableClose: true,
        maxWidth: '96vw'
      })
      .afterClosed()
      .subscribe((paymentId) => {
        if (!paymentId) return;
        this.dialogRef.close({
          discount: this.discount(),
          cashTendered: 0,
          cardAmount: this.total(),
          isNewCustomer: false,
          paymentId
        });
      });
  }

  tender = signal<Tender>('cash');
  discountMode = signal<DiscountMode>('amount');
  discountInput = signal(0);
  cashInput = signal(0);
  cardInput = signal(0);

  isNewCustomer = signal(false);
  selectedCustomerId = signal('');
  customerName = signal('');
  customerPhone = signal('');

  /** Subtotal before the cart-level discount — what a percentage applies to. */
  private baseSubtotal = calculateCheckout(this.data.lines, 0, this.data.vat).subtotal;

  discount = computed(() => resolveDiscount(this.baseSubtotal, this.discountInput(), this.discountMode()));

  checkout = computed(() => calculateCheckout(this.data.lines, this.discount(), this.data.vat));
  /** Profit after every discount and VAT; below zero the sale loses money (break-even passed). */
  loss = computed(() => {
    const profit = this.checkout().profit;
    const hasCost = this.data.lines.some((l) => (l.costPrice ?? 0) > 0);
    return hasCost && profit < 0 ? -profit : 0;
  });
  total = computed(() => this.checkout().total);

  /** Total without the cart discount, shown struck through while one is applied. */
  originalTotal = calculateCheckout(this.data.lines, 0, this.data.vat).total;

  split = computed(() => {
    const total = this.total();
    switch (this.tender()) {
      case 'card':
        return splitPayment(total, 0, total);
      case 'mixed':
        return splitPayment(total, this.cashInput(), this.cardInput());
      default:
        return splitPayment(total, this.cashInput(), 0);
    }
  });

  hasDebtPortion = computed(() => this.split().debt > 0);

  selectedCustomer = computed(() => this.data.customers.find((c) => c.id === this.selectedCustomerId()));

  /** Customer search by name (Latin or Cyrillic) or phone digits. */
  customerQuery = signal('');
  customerMatches = computed(() => {
    const q = normalizeForSearch(this.customerQuery().trim());
    const digits = this.customerQuery().replace(/\D/g, '');
    const list = !q
      ? this.data.customers
      : this.data.customers.filter(
          (c) => normalizeForSearch(c.name).includes(q) || (digits.length >= 3 && (c.phone ?? '').replace(/\D/g, '').includes(digits))
        );
    return list.slice(0, 30);
  });

  private selectedCustomerDebts = toSignal(
    toObservable(this.selectedCustomerId).pipe(
      switchMap((id) => (id ? this.debtService.getCustomerDebts(id) : of([])))
    ),
    { initialValue: [] }
  );

  currentDebtTotal = computed(() => this.selectedCustomerDebts().reduce((sum, d) => sum + d.remainingAmount, 0));

  creditLimitExceeded = computed(() => {
    if (this.isNewCustomer() || !this.hasDebtPortion()) return false;
    const limit = this.selectedCustomer()?.creditLimit;
    if (!limit) return false;
    return this.currentDebtTotal() + this.split().debt > limit;
  });

  creditLimitWarning = computed(() => {
    const limit = this.selectedCustomer()?.creditLimit;
    if (!this.creditLimitExceeded() || !limit) return '';
    return this.translateService.instant('pos.creditLimitExceeded', {
      limit: formatNumber(limit, 0),
      current: formatNumber(this.currentDebtTotal(), 0)
    });
  });

  canSubmit = computed(() => {
    if (this.total() < 0) return false;
    if (!this.hasDebtPortion()) return true;
    if (this.creditLimitExceeded()) return false;
    return this.isNewCustomer() ? this.customerName().trim().length > 0 : !!this.selectedCustomerId();
  });

  /** Common banknote-rounded amounts above the total, for one-tap cash entry. */
  quickAmounts = computed(() => {
    const due = this.tender() === 'mixed' ? Math.max(0, this.total() - this.cardInput()) : this.total();
    if (due <= 0) return [];
    const roundUp = (value: number, step: number) => Math.ceil(value / step) * step;
    const amounts = [due, roundUp(due, 1000), roundUp(due, 5000), roundUp(due, 10000), roundUp(due, 50000), roundUp(due, 100000)];
    return Array.from(new Set(amounts.map((a) => Math.round(a)))).sort((a, b) => a - b).slice(0, 5);
  });

  constructor() {
    this.cashInput.set(Math.ceil(this.total()));
    if (this.data.fiscal) {
      this.fiscal.paymentSystems().then((s) => this.paymentSystems.set(s), () => this.paymentSystems.set([]));
    }
  }

  // ---------------------------------------------------------------- touch keypad
  /** Which amount the on-screen keypad types into; the first key replaces it. */
  padTarget = signal<PadTarget>('cash');
  padText = signal('');
  padFresh = signal(true);
  /** Keypad shown: remembered per device; folded by default on short screens. */
  padShown = signal(PosPaymentDialogComponent.readPadShown());
  togglePad() {
    this.padShown.update((v) => !v);
    try {
      localStorage.setItem('pos.payPad', this.padShown() ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }
  private static readPadShown(): boolean {
    try {
      const saved = localStorage.getItem('pos.payPad');
      if (saved !== null) return saved === '1';
    } catch {
      /* storage unavailable */
    }
    return typeof window === 'undefined' || window.innerHeight >= 900;
  }

  focusPad(target: PadTarget) {
    this.padTarget.set(target);
    this.padFresh.set(true);
    this.padText.set('');
  }

  onPad(text: string) {
    this.padText.set(text);
    this.padFresh.set(false);
    const value = Number(text) || 0;
    const target = this.padTarget();
    if (target === 'cash') this.setCash(value);
    else if (target === 'card') this.setCard(value);
    else this.setDiscount(value);
  }

  quickCash(amount: number) {
    this.setCash(amount);
    this.focusPad('cash');
  }

  setTender(tender: Tender) {
    this.tender.set(tender);
    const total = Math.ceil(this.total());
    if (tender === 'cash') this.cashInput.set(total);
    if (tender === 'debt') {
      this.cashInput.set(0);
    }
    if (tender === 'mixed') {
      this.cardInput.set(0);
      this.cashInput.set(total);
    }
  }

  setDiscountMode(mode: DiscountMode) {
    this.discountMode.set(mode);
    this.discountInput.set(0);
    this.syncCashToTotal();
  }

  setDiscount(value: number) {
    this.discountInput.set(Math.max(0, +value || 0));
    this.syncCashToTotal();
  }

  /** In mixed mode, typing the card part auto-fills cash with the rest. */
  setCard(value: number) {
    this.cardInput.set(Math.max(0, +value || 0));
    this.cashInput.set(Math.max(0, Math.ceil(this.total() - this.cardInput())));
  }

  setCash(value: number) {
    this.cashInput.set(Math.max(0, +value || 0));
  }

  /** Keeps a cash-only payment exactly matching the total after the discount changes. */
  private syncCashToTotal() {
    if (this.tender() === 'cash') this.cashInput.set(Math.ceil(this.total()));
    if (this.tender() === 'mixed') this.cashInput.set(Math.max(0, Math.ceil(this.total() - this.cardInput())));
  }

  submit() {
    if (!this.canSubmit()) return;
    const split = this.split();

    this.dialogRef.close({
      discount: this.discount(),
      // Pass what was actually tendered (incl. change), the POS re-splits it.
      cashTendered: split.cash + split.change,
      cardAmount: split.card,
      isNewCustomer: this.isNewCustomer(),
      customerId: this.isNewCustomer() ? undefined : this.selectedCustomerId(),
      customerName: this.isNewCustomer() ? this.customerName().trim() : undefined,
      customerPhone: this.isNewCustomer() ? this.customerPhone().trim() : undefined
    });
  }

  cancel() {
    this.dialogRef.close();
  }
}
