import { Component, computed, inject } from '@angular/core';
import { RouterModule } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, of } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { ProductService } from '../../../core/services/product.service';
import { StockEntry, StockService } from '../../../core/services/stock.service';
import { SupplierService } from '../../../core/services/supplier.service';
import { ToastService } from '../../../core/services/toast.service';
import { TranslationService } from '../../../core/services/translation.service';
import { TranslatePipe } from '../../../core/pipes/translate.pipe';
import { SumPipe } from '../../../core/pipes/sum.pipe';
import { CurrencyDisplayPipe } from '../../../core/pipes/currency-display.pipe';
import { PRODUCT_UNITS } from '../../../core/constants/units';
import { ReorderGroup, buildReorderList, reorderText } from '../../../core/utils/reorder';

/** What to order, supplier by supplier: every product at or below its minimum stock. */
@Component({
  selector: 'app-reorder',
  standalone: true,
  imports: [RouterModule, MatButtonModule, MatIconModule, TranslatePipe, SumPipe, CurrencyDisplayPipe],
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <p class="page-head__eyebrow">{{ 'navigation.groupCatalog' | translate }}</p>
          <h1 class="page-title">{{ 'reorder.title' | translate }}</h1>
          <p class="page-subtitle">{{ 'reorder.subtitle' | translate }}</p>
        </div>
      </div>

      @for (g of groups(); track g.supplierId + g.supplierName) {
      <section class="card overflow-hidden">
        <div class="card__head flex flex-wrap items-center gap-2">
          <h2 class="card__title flex-1">{{ g.supplierName || ('reorder.noSupplier' | translate) }}</h2>
          <span class="text-sm text-muted">{{ g.lines.length }} {{ 'pos.positions' | translate }} · <b class="money">{{ g.total | currencyDisplay:0 }}</b></span>
          <button mat-stroked-button type="button" (click)="copy(g)"><mat-icon>content_copy</mat-icon>{{ 'reorder.copy' | translate }}</button>
          @if (g.supplierId) {
          <a mat-stroked-button [routerLink]="['/suppliers', g.supplierId]"><mat-icon>local_shipping</mat-icon>{{ 'navigation.suppliers' | translate }}</a>
          }
        </div>
        <table class="mobile-cards data-table w-full text-sm">
          <thead>
            <tr>
              <th>{{ 'table.name' | translate }}</th>
              <th class="text-right">{{ 'products.quantity' | translate }}</th>
              <th class="text-right">{{ 'reorder.min' | translate }}</th>
              <th class="text-right">{{ 'reorder.suggested' | translate }}</th>
              <th class="text-right">{{ 'form.cost' | translate }}</th>
            </tr>
          </thead>
          <tbody>
            @for (l of g.lines; track l.product.id) {
            <tr>
              <td [attr.data-label]="'table.name' | translate" class="font-medium">{{ l.product.name }}</td>
              <td [attr.data-label]="'products.quantity' | translate" class="text-right money" [class.text-loss]="l.product.quantity <= 0" [class.text-warn]="l.product.quantity > 0">{{ l.product.quantity | sum:2 }} {{ unitLabel(l.product.unit) }}</td>
              <td [attr.data-label]="'reorder.min' | translate" class="text-right money text-muted">{{ l.product.minQuantity | sum:2 }}</td>
              <td [attr.data-label]="'reorder.suggested' | translate" class="text-right money font-bold">{{ l.suggested | sum:2 }} {{ unitLabel(l.product.unit) }}</td>
              <td [attr.data-label]="'form.cost' | translate" class="text-right money">{{ l.lastCost | currencyDisplay:0 }}</td>
            </tr>
            }
          </tbody>
        </table>
      </section>
      } @empty {
      <div class="empty-state card">
        <mat-icon>task_alt</mat-icon>
        <p class="empty-state__title">{{ 'reorder.empty' | translate }}</p>
        <p class="text-sm max-w-sm">{{ 'reorder.emptyHint' | translate }}</p>
      </div>
      }
    </div>
  `
})
export class ReorderComponent {
  private translation = inject(TranslationService);
  private toast = inject(ToastService);
  private products = toSignal(inject(ProductService).getProducts(), { initialValue: [] });
  private entries = toSignal(inject(StockService).getStockEntries().pipe(catchError(() => of([] as StockEntry[]))), { initialValue: [] as StockEntry[] });
  private suppliers = toSignal(inject(SupplierService).getSuppliers().pipe(catchError(() => of([]))), { initialValue: [] });

  groups = computed<ReorderGroup[]>(() =>
    buildReorderList(this.products(), this.entries(), new Map(this.suppliers().map((s) => [s.id, s.name])))
  );

  unitLabel(unit: string | undefined): string {
    if (!unit) return '';
    return (PRODUCT_UNITS as readonly string[]).includes(unit) ? this.translation.translate('units.' + unit) : unit;
  }

  async copy(group: ReorderGroup) {
    try {
      await navigator.clipboard.writeText(reorderText(group, (u) => this.unitLabel(u)));
      this.toast.success(this.translation.translate('reorder.copied'));
    } catch {
      this.toast.error(this.translation.translate('messages.error'));
    }
  }
}
