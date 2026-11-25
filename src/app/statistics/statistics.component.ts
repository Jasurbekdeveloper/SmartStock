import { computePnl } from '../core/utils/finance';
import { RouterModule } from '@angular/router';
import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslateModule } from '@ngx-translate/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, of, switchMap } from 'rxjs';
import { DEFAULT_RANGE_DAYS, daysAgo, endOfDay, startOfDay } from '../core/utils/date-range';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatTooltipModule } from '@angular/material/tooltip';
import type { ChartConfiguration } from 'chart.js';
import { BaseChartDirective, provideCharts, withDefaultRegisterables } from 'ng2-charts';
import { Sale, SaleReturn, SalesService, saleNetProfit, saleNetTotal } from '../core/services/sales.service';
import { Debt, DebtService } from '../core/services/debt.service';
import { TranslationService } from '../core/services/translation.service';
import { TranslatePipe } from '../core/pipes/translate.pipe';
import { SumPipe } from '../core/pipes/sum.pipe';
import { CurrencyDisplayPipe } from '../core/pipes/currency-display.pipe';
import { exportReportsToExcel, exportToExcel } from '../core/utils/excel-export';
import { Product, ProductService } from '../core/services/product.service';
import { productAttributes } from '../core/utils/product-variants';

interface MonthlyReportRow {
  month: string;
  ordersCount: number;
  revenue: number;
}

interface TopProductRow {
  productName: string;
  quantity: number;
  revenue: number;
}

interface TopDebtorRow {
  customerName: string;
  customerPhone: string;
  remainingAmount: number;
}

interface PaymentMethodStat {
  method: string;
  count: number;
  amount: number;
}

const CHART_COLORS = ['#16a593', '#2563eb', '#f59e0b', '#8b5cf6', '#ef4444', '#0ea5e9', '#84cc16', '#ec4899'];

@Component({
  selector: 'app-statistics',
  standalone: true,
  imports: [RouterModule,
    CommonModule,
    FormsModule,
    TranslatePipe,
    TranslateModule,
    SumPipe,
    CurrencyDisplayPipe,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatDatepickerModule,
    MatTooltipModule,
    BaseChartDirective
  ],
  // Registered here (component-level) rather than in app.config.ts so that chart.js
  // is only pulled into the lazy `statistics` route chunk, not the eager main bundle
  // — verified empirically against the production build output.
  providers: [provideCharts(withDefaultRegisterables())],
  templateUrl: './statistics.component.html',
  styleUrl: './statistics.component.css'
})
export class StatisticsComponent {
  private salesService: SalesService = inject(SalesService);
  private debtService: DebtService = inject(DebtService);
  private translation: TranslationService = inject(TranslationService);
  private productService = inject(ProductService);

  /** The period is part of the Firestore query (not only a client-side filter), so it
   *  always has a start — the last DEFAULT_RANGE_DAYS days unless the user picks one. */
  fromDate = signal<Date | null>(daysAgo(DEFAULT_RANGE_DAYS));
  toDate = signal<Date | null>(null);

  private range = computed(() => ({
    from: startOfDay(this.fromDate() ?? daysAgo(DEFAULT_RANGE_DAYS)),
    to: this.toDate() ? endOfDay(this.toDate()!) : null
  }));

  sales = toSignal(
    toObservable(this.range).pipe(switchMap(({ from, to }) => this.salesService.getSalesInRange(from, to))),
    { initialValue: [] as Sale[] }
  );
  debts = toSignal(this.debtService.getDebts(), { initialValue: [] as Debt[] });
  private returns = toSignal(
    toObservable(this.range).pipe(switchMap(({ from }) => this.salesService.getReturnsSince(from).pipe(catchError(() => of([] as SaleReturn[]))))),
    { initialValue: [] as SaleReturn[] }
  );
  private periodReturns = computed(() => {
    const to = this.range().to;
    return this.returns().filter((r) => !to || !r.createdAt || new Date(r.createdAt) <= to);
  });

  /** Per cashier: receipts, money taken (net of returns), average receipt, returns made. */
  cashierReport = computed(() => {
    const rows = new Map<string, { name: string; receipts: number; revenue: number; discount: number; returns: number; refunded: number }>();
    const row = (id: string, name?: string) => {
      let r = rows.get(id);
      if (!r) rows.set(id, (r = { name: name || '—', receipts: 0, revenue: 0, discount: 0, returns: 0, refunded: 0 }));
      return r;
    };
    for (const s of this.filteredSales()) {
      const r = row(s.cashierId ?? '', s.cashierName);
      r.receipts++;
      r.revenue += saleNetTotal(s);
      r.discount += (s.discount ?? 0) + s.items.reduce((sum, i) => sum + (i.discount ?? 0), 0);
    }
    for (const ret of this.periodReturns()) {
      const r = row(ret.cashierId ?? '', ret.cashierName);
      r.returns++;
      r.refunded += ret.refundAmount ?? 0;
    }
    return [...rows.values()].map((r) => ({ ...r, average: r.receipts ? r.revenue / r.receipts : 0 })).sort((a, b) => b.revenue - a.revenue);
  });

  /** Returns by reason (the list picked in the return dialog; older free-text ones as "other"). */
  returnReasons = computed(() => {
    const rows = new Map<string, { code: string; count: number; amount: number }>();
    for (const ret of this.periodReturns()) {
      const code = ret.reasonCode || 'other';
      const r = rows.get(code) ?? { code, count: 0, amount: 0 };
      r.count++;
      r.amount += (ret.refundAmount ?? 0) + (ret.debtReduction ?? 0);
      rows.set(code, r);
    }
    return [...rows.values()].sort((a, b) => b.amount - a.amount);
  });
  customers = toSignal(this.debtService.getCustomers(), { initialValue: [] });
  products = toSignal(this.productService.getProducts(), { initialValue: [] as Product[] });

  onFromDateChange(value: Date | null) {
    this.fromDate.set(value);
  }

  onToDateChange(value: Date | null) {
    this.toDate.set(value);
  }

  clearDateRange() {
    this.fromDate.set(daysAgo(DEFAULT_RANGE_DAYS));
    this.toDate.set(null);
  }

  /** Every KPI/table/chart on this page reads from this (and `filteredDebts`)
   *  instead of the raw `sales()`/`debts()` signals, so the selected date range
   *  is reflected consistently across the whole page. */
  filteredSales = computed(() => {
    const from = this.fromDate();
    const to = this.toDate();
    if (!from && !to) return this.sales();

    return this.sales().filter((sale) => {
      const createdAt = new Date(sale.createdAt);
      if (from && createdAt < from) return false;
      if (to) {
        const toEnd = new Date(to);
        toEnd.setHours(23, 59, 59, 999);
        if (createdAt > toEnd) return false;
      }
      return true;
    });
  });

  /** True while the period is the automatic default rather than one the user picked. */
  private isDefaultRange = computed(() => {
    const from = this.fromDate();
    return !this.toDate() && (!from || startOfDay(from).getTime() === daysAgo(DEFAULT_RANGE_DAYS).getTime());
  });

  /** Debts are all loaded (outstanding balances need every open debt), so with the
   *  default period they stay unfiltered — "outstanding" means all of it, as before. */
  filteredDebts = computed(() => {
    const from = this.fromDate();
    const to = this.toDate();
    if (this.isDefaultRange() || (!from && !to)) return this.debts();

    return this.debts().filter((debt) => {
      const createdAt = new Date(debt.createdAt);
      if (from && createdAt < from) return false;
      if (to) {
        const toEnd = new Date(to);
        toEnd.setHours(23, 59, 59, 999);
        if (createdAt > toEnd) return false;
      }
      return true;
    });
  });

  totalSales = computed(() => this.filteredSales().length);

  totalRevenue = computed(() => this.filteredSales().reduce((sum, s) => sum + saleNetTotal(s), 0));

  averageOrderValue = computed(() => (this.totalSales() > 0 ? this.totalRevenue() / this.totalSales() : 0));

  /** Sum of every filtered sale's `totalNetProfit`. Older sales made before net-profit
   *  tracking existed simply omit the field, so `?? 0` treats them as contributing zero
   *  rather than poisoning the sum with `NaN` — see the `profitCaveat` note in the template. */
  totalNetProfit = computed(() => this.filteredSales().reduce((sum, s) => sum + saleNetProfit(s), 0));

  /** Margin = profit / revenue WITHOUT VAT (the VAT belongs to the budget), the same
   *  figure as "Yalpi marja" in P&L. Dividing by the VAT-inclusive revenue showed
   *  17.9% where P&L showed 20%. */
  profitMargin = computed(() => computePnl(this.filteredSales(), []).grossMargin * 100);

  /** Full per-method breakdown (count + amount) — feeds the payment-method pie
   *  chart; `topPaymentMethod` below is just its first (largest) entry. */
  paymentMethodBreakdown = computed<PaymentMethodStat[]>(() => {
    const stats = new Map<string, PaymentMethodStat>();
    for (const sale of this.filteredSales()) {
      const row = stats.get(sale.paymentMethod);
      if (row) {
        row.count++;
        row.amount += saleNetTotal(sale);
      } else {
        stats.set(sale.paymentMethod, { method: sale.paymentMethod, count: 1, amount: saleNetTotal(sale) });
      }
    }
    return Array.from(stats.values()).sort((a, b) => b.amount - a.amount);
  });

  topPaymentMethod = computed(() => {
    const method = this.paymentMethodBreakdown()[0]?.method;
    return method ? this.translation.translate(`pos.${method}`) : '—';
  });

  /** One row per calendar month that has at least one sale, most recent first. */
  monthlyReport = computed<MonthlyReportRow[]>(() => {
    const byMonth = new Map<string, MonthlyReportRow>();
    for (const sale of this.filteredSales()) {
      const date = new Date(sale.createdAt);
      const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const row = byMonth.get(month);
      if (row) {
        row.ordersCount++;
        row.revenue += saleNetTotal(sale);
      } else {
        byMonth.set(month, { month, ordersCount: 1, revenue: saleNetTotal(sale) });
      }
    }
    return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? 1 : -1));
  });

  recentSales = computed(() => this.filteredSales().slice(0, 10));

  /** Aggregated across every sale's line items, most units sold first. */
  topProducts = computed<TopProductRow[]>(() => {
    const byProduct = new Map<string, TopProductRow>();
    for (const sale of this.filteredSales()) {
      for (const item of sale.items) {
        const row = byProduct.get(item.productId);
        if (row) {
          row.quantity += item.quantity;
          row.revenue += item.total;
        } else {
          byProduct.set(item.productId, { productName: item.productName, quantity: item.quantity, revenue: item.total });
        }
      }
    }
    // Today's name, not the one snapshotted on old receipts ("sement 400" → "Sement M400").
    const names = new Map(this.products().map((p) => [p.id, p.name]));
    for (const [id, row] of byProduct) row.productName = names.get(id) ?? row.productName;
    return Array.from(byProduct.values())
      // By money taken: 100 boxes of matches must not outrank one fridge.
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10);
  });

  totalOutstanding = computed(() => this.filteredDebts().reduce((sum, d) => sum + d.remainingAmount, 0));

  totalCollected = computed(() => this.filteredDebts().reduce((sum, d) => sum + d.paidAmount, 0));

  customersWithDebtCount = computed(
    () => new Set(this.filteredDebts().filter((d) => d.remainingAmount > 0).map((d) => d.customerId)).size
  );

  /** One row per customer with an outstanding balance, largest debt first. */
  topDebtors = computed<TopDebtorRow[]>(() => {
    const byCustomer = new Map<string, number>();
    for (const debt of this.filteredDebts()) {
      byCustomer.set(debt.customerId, (byCustomer.get(debt.customerId) ?? 0) + debt.remainingAmount);
    }
    const customers = this.customers();
    return Array.from(byCustomer.entries())
      .filter(([, remaining]) => remaining > 0)
      .map(([customerId, remainingAmount]) => {
        const customer = customers.find((c) => c.id === customerId);
        return {
          customerName: customer?.name ?? customerId,
          customerPhone: customer?.phone ?? '',
          remainingAmount
        };
      })
      .sort((a, b) => b.remainingAmount - a.remainingAmount)
      .slice(0, 10);
  });

  /** Revenue-over-time (line chart). Buckets daily within the selected range;
   *  falls back to monthly buckets when the span exceeds ~60 days so the chart
   *  doesn't render hundreds of unreadable daily points. */
  revenueChartData = computed<ChartConfiguration<'line'>['data']>(() => {
    this.translation.currentLanguage$();
    const sales = this.filteredSales();
    const label = this.translation.translate('statistics.revenue');

    if (sales.length === 0) {
      return { labels: [], datasets: [{ data: [], label, borderColor: CHART_COLORS[0], backgroundColor: CHART_COLORS[0] + '33', fill: true, tension: 0 }] };
    }

    const timestamps = sales.map((s) => new Date(s.createdAt).getTime());
    const spanDays = (Math.max(...timestamps) - Math.min(...timestamps)) / 86400000;
    const monthly = spanDays > 60;

    const buckets = new Map<string, number>();
    for (const sale of sales) {
      const d = new Date(sale.createdAt);
      const key = monthly
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
        : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      buckets.set(key, (buckets.get(key) ?? 0) + saleNetTotal(sale));
    }
    const sortedKeys = Array.from(buckets.keys()).sort();

    return {
      labels: sortedKeys,
      datasets: [
        {
          data: sortedKeys.map((k) => buckets.get(k) ?? 0),
          label,
          borderColor: CHART_COLORS[0],
          backgroundColor: CHART_COLORS[0] + '33',
          fill: true,
          tension: 0
        }
      ]
    };
  });

  revenueChartOptions: ChartConfiguration<'line'>['options'] = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { y: { beginAtZero: true } }
  };

  /** Top-selling products (bar chart) — re-renders `topProducts` as a chart. */
  topProductsChartData = computed<ChartConfiguration<'bar'>['data']>(() => {
    this.translation.currentLanguage$();
    const rows = this.topProducts();
    return {
      labels: rows.map((r) => r.productName),
      datasets: [
        {
          data: rows.map((r) => r.quantity),
          label: this.translation.translate('statistics.quantitySold'),
          backgroundColor: CHART_COLORS[1]
        }
      ]
    };
  });

  topProductsChartOptions: ChartConfiguration<'bar'>['options'] = {
    responsive: true,
    maintainAspectRatio: false,
    indexAxis: 'y',
    plugins: { legend: { display: false } },
    scales: { x: { beginAtZero: true } }
  };

  /** Payment-method breakdown (doughnut chart), by amount. */
  paymentMethodChartData = computed<ChartConfiguration<'doughnut'>['data']>(() => {
    this.translation.currentLanguage$();
    const rows = this.paymentMethodBreakdown();
    return {
      labels: rows.map((r) => this.translation.translate(`pos.${r.method}`) || r.method),
      datasets: [
        {
          data: rows.map((r) => r.amount),
          backgroundColor: CHART_COLORS
        }
      ]
    };
  });

  paymentMethodChartOptions: ChartConfiguration<'doughnut'>['options'] = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { position: 'bottom' } }
  };

  exportMonthlyReport() {
    const t = (key: string) => this.translation.translate(key);
    exportToExcel(
      t('statistics.monthlyReport'),
      t('statistics.monthlyReport'),
      this.monthlyReport().map((row) => ({
        [t('statistics.month')]: row.month,
        [t('statistics.ordersCount')]: row.ordersCount,
        [t('statistics.revenue')]: row.revenue
      }))
    );
  }

  exportRecentSales() {
    const t = (key: string) => this.translation.translate(key);
    exportToExcel(
      t('statistics.recentSales'),
      t('statistics.recentSales'),
      this.recentSales().map((sale) => ({
        [t('table.saleId')]: sale.id,
        [t('table.items')]: sale.items.length,
        [t('table.total')]: sale.total,
        [t('table.date')]: new Date(sale.createdAt).toLocaleString()
      }))
    );
  }

  exportTopProducts() {
    const t = (key: string) => this.translation.translate(key);
    exportToExcel(
      t('statistics.topProducts'),
      t('statistics.topProducts'),
      this.topProducts().map((row) => ({
        [t('table.name')]: row.productName,
        [t('statistics.quantitySold')]: row.quantity,
        [t('statistics.revenue')]: row.revenue
      }))
    );
  }

  exportDebtStatistics() {
    const t = (key: string) => this.translation.translate(key);
    exportToExcel(
      t('statistics.debtStatistics'),
      t('statistics.topDebtors'),
      this.topDebtors().map((row) => ({
        [t('debts.customer')]: row.customerName,
        [t('debts.customerPhone')]: row.customerPhone,
        [t('debts.remainingAmount')]: row.remainingAmount
      }))
    );
  }

  exportCompleteReport(): void {
    const t = (key: string) => this.translation.translate(key);
    const sheets = [
      {
        name: t('statistics.recentSales'),
        rows: this.filteredSales().map((sale) => ({
          [t('table.saleId')]: sale.receiptNo ?? sale.id,
          [t('table.items')]: sale.items.length,
          [t('table.total')]: saleNetTotal(sale),
          [t('pos.paymentMethod')]: t(`pos.${sale.paymentMethod}`),
          [t('table.date')]: new Date(sale.createdAt).toLocaleString()
        }))
      },
      {
        name: t('statistics.monthlyReport'),
        rows: this.monthlyReport().map((row) => ({
          [t('statistics.month')]: row.month,
          [t('statistics.ordersCount')]: row.ordersCount,
          [t('statistics.revenue')]: row.revenue
        }))
      },
      {
        name: t('statistics.topProducts'),
        rows: this.topProducts().map((row) => ({
          [t('table.name')]: row.productName,
          [t('statistics.quantitySold')]: row.quantity,
          [t('statistics.revenue')]: row.revenue
        }))
      },
      {
        name: t('statistics.topDebtors'),
        rows: this.topDebtors().map((row) => ({
          [t('debts.customer')]: row.customerName,
          [t('debts.customerPhone')]: row.customerPhone,
          [t('debts.remainingAmount')]: row.remainingAmount
        }))
      },
      {
        name: t('statistics.inventory'),
        rows: this.products().map((product) => ({
          [t('products.name')]: product.name,
          [t('products.sku')]: product.sku ?? '',
          [t('products.attributes')]: productAttributes(product).map((a) => a.name + ': ' + a.value).join('; '),
          [t('form.barcode')]: product.barcode,
          [t('products.quantity')]: product.quantity,
          [t('products.unit')]: t(`units.${product.unit}`),
          [t('products.minQuantity')]: product.minQuantity ?? 0
        }))
      }
    ];
    const date = new Date().toISOString().slice(0, 10);
    exportReportsToExcel(`${t('statistics.title')}-${date}`, sheets);
  }
}
