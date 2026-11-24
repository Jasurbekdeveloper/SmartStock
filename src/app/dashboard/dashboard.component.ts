import { Component, OnInit, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, of } from 'rxjs';
import { Sale, SaleReturn, SalesService, saleCardIn, saleCashIn, saleNetProfit, saleNetTotal } from '../core/services/sales.service';
import { roundMoney } from '../core/utils/pos-math';
import { Product, ProductService } from '../core/services/product.service';
import { SettingsService } from '../core/services/settings.service';
import { Customer, Debt, DebtService } from '../core/services/debt.service';
import { ToastService } from '../core/services/toast.service';
import { TranslatePipe } from '../core/pipes/translate.pipe';
import { SumPipe } from '../core/pipes/sum.pipe';
import { CurrencyDisplayPipe } from '../core/pipes/currency-display.pipe';
import { formatCompact, formatNumber } from '../core/utils/format-number';
import { daysAgo } from '../core/utils/date-range';
import { expiryAttention } from '../core/utils/batches';
import { BatchService } from '../core/services/batch.service';
import { AuthService } from '../core/services/auth.service';
import { Permission } from '../core/auth/permissions';
import {
  debtDueToastStorageKey,
  isLowStock,
  isOverdueDebt,
  lowStockToastStorageKey,
  markToastShown,
  shouldShowToast
} from '../core/utils/low-stock-alert.util';

interface StatCard {
  label: string;
  value: string;
  /** Same value, shortened for phones ("629,7 mln so'm"). */
  short?: string;
  icon: string;
  /** Full literal Tailwind classes (dynamically built class names get purged). */
  tone: string;
  /** Secondary line under the value, e.g. change vs. yesterday. */
  hint?: string;
  caveat?: string;
}

interface DayBar {
  label: string;
  value: number;
  /** 0–100, relative to the best day in the window. */
  pct: number;
  isToday: boolean;
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    TranslatePipe,
    TranslateModule,
    SumPipe,
    CurrencyDisplayPipe,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule
  ],
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.css'
})
export class DashboardComponent implements OnInit {
  private settingsService = inject(SettingsService);
  private debtService = inject(DebtService);
  private toastService = inject(ToastService);
  private translateService = inject(TranslateService);

  sales = signal<Sale[]>([]);
  lowStockProducts = signal<Product[]>([]);

  /** Latest snapshots kept around only to drive the one-time low-stock/debt-due alert
   *  check below (`null` until each collection's first snapshot arrives) — not
   *  rendered anywhere, so they stay private. */
  private latestProducts = signal<Product[] | null>(null);
  private latestDebts = signal<Debt[] | null>(null);
  private latestCustomers = signal<Customer[] | null>(null);
  /** Ensures the check (in-app toast + Telegram) runs once per dashboard visit, not
   *  on every subsequent live snapshot update — dedup windows already prevent spam,
   *  but there's no reason to re-run the whole check on every Firestore update. */
  private alertsChecked = false;

  /** One sale = one receipt. Revenue figures are net of returns. */
  todaySales = computed(() => this.sales().filter((s) => sameDay(new Date(s.createdAt), new Date())));
  private yesterdaySales = computed(() => {
    const y = new Date();
    y.setDate(y.getDate() - 1);
    return this.sales().filter((s) => sameDay(new Date(s.createdAt), y));
  });
  receiptsToday = computed(() => this.todaySales().length);
  todayRevenue = computed(() => roundMoney(this.todaySales().reduce((sum, s) => sum + saleNetTotal(s), 0)));
  private yesterdayRevenue = computed(() => this.yesterdaySales().reduce((sum, s) => sum + saleNetTotal(s), 0));
  avgReceiptValue = computed(() => {
    const count = this.receiptsToday();
    return count > 0 ? this.todayRevenue() / count : 0;
  });
  todayNetProfit = computed(() => this.todaySales().reduce((sum, s) => sum + saleNetProfit(s), 0));

  private todayReturns = toSignal(
    inject(SalesService)
      .getReturnsSince(new Date(new Date().setHours(0, 0, 0, 0)))
      .pipe(catchError(() => of([] as SaleReturn[]))),
    { initialValue: [] as SaleReturn[] }
  );

  todayPayments = computed(() => {
    const sales = this.todaySales();
    const cash = sales.reduce((s, x) => s + saleCashIn(x), 0);
    const card = sales.reduce((s, x) => s + saleCardIn(x), 0);
    const debt = sales.reduce((s, x) => s + (x.debtAmount ?? 0), 0);
    // Money given back today (returns), shown against the same scale.
    const refunds = this.todayReturns().reduce((s, r) => s + (r.refundAmount ?? 0), 0);
    const total = cash + card + debt || 1;
    return [
      { key: 'pos.cash', value: cash, pct: (cash / total) * 100, bar: 'var(--success)' },
      { key: 'pos.card', value: card, pct: (card / total) * 100, bar: 'var(--info)' },
      { key: 'pos.debit', value: debt, pct: (debt / total) * 100, bar: 'var(--warning)' },
      { key: 'dashboard.refunds', value: -refunds, pct: (refunds / total) * 100, bar: 'var(--danger)' }
    ];
  });

  /** Revenue for each of the last 7 days, oldest first. */
  last7Days = computed<DayBar[]>(() => {
    const days: { date: Date; value: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      days.push({ date: d, value: 0 });
    }
    const first = days[0].date.getTime();
    for (const sale of this.sales()) {
      const t = new Date(sale.createdAt);
      if (t.getTime() < first) continue;
      const day = days.find((d) => sameDay(d.date, t));
      if (day) day.value += saleNetTotal(sale);
    }
    const max = Math.max(1, ...days.map((d) => d.value));
    return days.map((d, i) => ({
      // Numeric day: browser weekday names came out in English.
      label: `${String(d.date.getDate()).padStart(2, '0')}.${String(d.date.getMonth() + 1).padStart(2, '0')}`,
      value: d.value,
      pct: Math.max(2, (d.value / max) * 100),
      isToday: i === days.length - 1
    }));
  });

  private auth = inject(AuthService);
  private activeBatches = toSignal(inject(BatchService).getActiveBatches().pipe(catchError(() => of([]))), { initialValue: [] });

  /** Things that need someone's attention today, each linking to where it's handled. */
  attention = computed(() => {
    const products = this.latestProducts() ?? [];
    const dated = expiryAttention(products, this.activeBatches());
    const expired = dated.expired.size;
    const expiring = dated.expiring.size;
    const overdue = (this.latestDebts() ?? []).filter((d) => isOverdueDebt(d)).length;
    return [
      { key: 'dashboard.attnLowStock', count: this.lowStockProducts().length, icon: 'inventory', tone: 'tone-red', link: '/stock/reorder' },
      { key: 'dashboard.attnExpired', count: expired, icon: 'event_busy', tone: 'tone-red', link: '/stock/expiry' },
      { key: 'dashboard.attnExpiring', count: expiring, icon: 'hourglass_bottom', tone: 'tone-amber', link: '/stock/expiry' },
      { key: 'dashboard.attnOverdue', count: overdue, icon: 'schedule', tone: 'tone-amber', link: '/debts/list' }
    ];
  });

  /** Shortcut tiles, filtered by role. */
  shortcuts = computed(() => {
    const all: { key: string; icon: string; link: string; permission: Permission }[] = [
      { key: 'navigation.pos', icon: 'point_of_sale', link: '/pos', permission: 'pos.sell' },
      { key: 'header.quickEntry', icon: 'bolt', link: '/products/quick', permission: 'products.manage' },
      { key: 'stock.stockIn', icon: 'move_to_inbox', link: '/stock/in', permission: 'stock.manage' },
      { key: 'header.newExpense', icon: 'payments', link: '/finance/expenses', permission: 'finance.manage' },
      { key: 'navigation.pnl', icon: 'query_stats', link: '/finance/pnl', permission: 'finance.manage' },
      { key: 'navigation.debts', icon: 'account_balance_wallet', link: '/debts/list', permission: 'debts.manage' }
    ];
    return all.filter((s) => this.auth.can(s.permission));
  });

  outstandingDebt = computed(() =>
    (this.latestDebts() ?? []).reduce((sum, d) => sum + Math.max(0, d.remainingAmount), 0)
  );

  /** `computed()` rather than a signal set imperatively from `ngOnInit`'s subscribe —
   *  this must also recompute if the currency symbol changes in Settings without a
   *  fresh sale coming in, not only when `sales()` changes. */
  stats = computed<StatCard[]>(() => {
    const symbol = this.settingsService.currencySymbol();
    const money = (v: number) => `${formatNumber(v, 0)} ${symbol}`;
    const short = (v: number) => `${formatCompact(v)} ${symbol}`;
    const yesterday = this.yesterdayRevenue();
    const change = yesterday > 0 ? ((this.todayRevenue() - yesterday) / yesterday) * 100 : null;
    const changeHint = change === null ? undefined : `${change >= 0 ? '▲' : '▼'} ${formatNumber(Math.abs(change), 1)}%`;

    return [
      {
        label: 'dashboard.todayRevenue',
        value: money(this.todayRevenue()),
        short: short(this.todayRevenue()),
        icon: 'payments',
        tone: 'tone-brand',
        hint: changeHint
      },
      {
        label: 'dashboard.receiptsToday',
        value: formatNumber(this.receiptsToday(), 0),
        icon: 'receipt_long',
        tone: 'tone-blue'
      },
      {
        label: 'dashboard.avgReceiptValue',
        value: money(this.avgReceiptValue()),
        short: short(this.avgReceiptValue()),
        icon: 'shopping_basket',
        tone: 'tone-gray'
      },
      {
        label: 'dashboard.todayNetProfit',
        value: money(this.todayNetProfit()),
        short: short(this.todayNetProfit()),
        icon: 'savings',
        tone: 'tone-green',
        caveat: 'dashboard.profitCaveat'
      },
      {
        label: 'dashboard.outstandingDebt',
        value: money(this.outstandingDebt()),
        short: short(this.outstandingDebt()),
        icon: 'account_balance_wallet',
        tone: 'tone-amber'
      }
    ];
  });

  constructor(
    private salesService: SalesService,
    private productService: ProductService
  ) {}

  ngOnInit() {
    // Today's KPIs and the 7-day chart need nothing older than a week.
    this.salesService.getSalesInRange(daysAgo(7)).subscribe(sales => {
      this.sales.set(sales);
    });

    this.productService.getProducts().subscribe(products => {
      this.lowStockProducts.set(products.filter(isLowStock));
      this.latestProducts.set(products);
      this.tryRunAlertCheck();
    });

    this.debtService.getDebts().subscribe(debts => {
      this.latestDebts.set(debts);
      this.tryRunAlertCheck();
    });

    this.debtService.getCustomers().subscribe(customers => {
      this.latestCustomers.set(customers);
      this.tryRunAlertCheck();
    });
  }

  itemNames(sale: Sale): string {
    return sale.items.map((item) => `${item.productName} x${item.quantity}`).join(', ');
  }

  /** Runs the low-stock/debt-due alert check once products, debts AND customers (for
   *  readable names in the alert text) have all delivered their first snapshot. */
  private tryRunAlertCheck(): void {
    if (this.alertsChecked) return;
    const products = this.latestProducts();
    const debts = this.latestDebts();
    const customers = this.latestCustomers();
    if (products === null || debts === null || customers === null) return;

    this.alertsChecked = true;
    // Telegram alerts are sent by the server (Settings → Telegram reports).
    this.showInAppAlerts(products, debts, customers);
  }

  private customerName(customerId: string, customers: Customer[]): string {
    return customers.find(c => c.id === customerId)?.name ?? customerId;
  }

  /** In-app toast, deduped via `localStorage` (inherently per-device, which is fine —
   *  the toast is only ever seen by whoever's browser it fires in). */
  private showInAppAlerts(products: Product[], debts: Debt[], customers: Customer[]): void {
    for (const product of products.filter(isLowStock)) {
      const key = lowStockToastStorageKey(product.id);
      if (!shouldShowToast(key)) continue;
      this.toastService.error(
        this.translateService.instant('dashboard.lowStockAlert', {
          name: product.name,
          quantity: formatNumber(product.quantity, 2),
          unit: this.translateService.instant('units.' + product.unit)
        })
      );
      markToastShown(key);
    }

    for (const debt of debts.filter(isOverdueDebt)) {
      const key = debtDueToastStorageKey(debt.id);
      if (!shouldShowToast(key)) continue;
      this.toastService.error(
        this.translateService.instant('dashboard.debtDueAlert', {
          name: this.customerName(debt.customerId, customers),
          amount: formatNumber(debt.remainingAmount, 0)
        })
      );
      markToastShown(key);
    }
  }


}
