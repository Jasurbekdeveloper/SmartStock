import { roundMoney } from '../../../core/utils/pos-math';
import { PinDialogComponent } from '../../../shared/components/pin-dialog/pin-dialog.component';
import { Approver } from '../../../core/services/approval-pin.service';
import { roleCan } from '../../../core/auth/permissions';
import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { Sale, SalesService, saleCardIn, saleCashIn } from '../../../core/services/sales.service';
import { DebtService } from '../../../core/services/debt.service';
import { AuthService } from '../../../core/services/auth.service';
import { Shift, ShiftService, insufficientCashMessage } from '../../../core/services/shift.service';
import { ToastService } from '../../../core/services/toast.service';
import { TranslationService } from '../../../core/services/translation.service';
import { TranslatePipe } from '../../../core/pipes/translate.pipe';
import { SumPipe } from '../../../core/pipes/sum.pipe';
import { CurrencyDisplayPipe } from '../../../core/pipes/currency-display.pipe';
import { firstValueFrom, take } from 'rxjs';
import { FiscalReceipt, FiscalService, fiscalErrorText } from '../../../core/services/fiscal.service';
import { ProductService } from '../../../core/services/product.service';
import { FiscalLineInput, fiscalProblems, isFiscalQrUrl, toFiscalLines, toTiyin } from '../../../core/utils/fiscal-receipt';
import { SettingsService } from '../../../core/services/settings.service';
import { ReturnDialogComponent, ReturnDialogData, ReturnDialogResult } from '../../components/return-dialog/return-dialog.component';

@Component({
  selector: 'app-sale-detail',
  standalone: true,
  imports: [CommonModule, RouterModule, TranslatePipe, SumPipe, CurrencyDisplayPipe, MatCardModule, MatButtonModule, MatIconModule],
  templateUrl: './sale-detail.component.html',
  styleUrl: './sale-detail.component.css'
})
export class SaleDetailComponent {
  private salesService = inject(SalesService);
  private debtService = inject(DebtService);
  private authService = inject(AuthService);
  private shiftService = inject(ShiftService);
  private toast = inject(ToastService);
  private translation = inject(TranslationService);
  private dialog = inject(MatDialog);
  private fiscal = inject(FiscalService);
  private productService = inject(ProductService);
  private settingsService = inject(SettingsService);
  private route = inject(ActivatedRoute);

  private saleId = this.route.snapshot.paramMap.get('id') ?? '';

  sale = toSignal(this.salesService.getSaleById(this.saleId), { initialValue: undefined });
  returns = toSignal(this.salesService.getReturnsForSale(this.saleId), { initialValue: [] });
  customers = toSignal(this.debtService.getCustomers(), { initialValue: [] });
  private currentUser = toSignal(this.authService.currentUser$, { initialValue: null });

  cash = saleCashIn;
  card = saleCardIn;

  returnedQty = computed(() => {
    const map = new Map<string, number>();
    for (const r of this.returns()) {
      for (const item of r.items) map.set(item.productId, (map.get(item.productId) ?? 0) + item.quantity);
    }
    return map;
  });

  canReturn = computed(() => {
    const sale = this.sale();
    if (!sale || !this.authService.can('sales.refund')) return false;
    // Mirrors firestore.rules: a cashier returns their own sales; roles that see every sale, any.
    if (!this.authService.can('sales.viewAll') && sale.cashierId !== this.currentUser()?.uid) return false;
    const returned = this.returnedQty();
    const soldByProduct = new Map<string, number>();
    for (const item of sale.items) soldByProduct.set(item.productId, (soldByProduct.get(item.productId) ?? 0) + item.quantity);
    return [...soldByProduct].some(([id, qty]) => qty > (returned.get(id) ?? 0));
  });

  /** Fiscal is on at this till and this cash/card sale (no debt, no returns yet) never
   *  got a receipt — it can be sent now. */
  canSendFiscal = computed(() => {
    const sale = this.sale();
    return !!sale && !sale.fiscal && this.fiscal.enabled() && !(sale.debtAmount ?? 0) && this.returns().length === 0;
  });
  sendingFiscal = signal(false);

  /** Sends the receipt of a sale that was saved without one (fiscal was off or the
   *  agent was down), with the same lines and payment split. */
  async sendFiscal() {
    const sale = this.sale();
    if (!sale || !this.canSendFiscal() || this.sendingFiscal()) return;
    this.sendingFiscal.set(true);
    try {
      const products = new Map((await firstValueFrom(this.productService.getProducts())).map((p) => [p.id, p]));
      const lineSum = sale.items.reduce((s, item) => s + item.total, 0);
      const ratio = lineSum > 0 ? sale.total / lineSum : 0;
      const lines: FiscalLineInput[] = sale.items.map((item) => {
        const product = products.get(item.productId);
        const paid = roundMoney(item.finalTotal ?? item.total * ratio);
        return {
          productId: item.productId,
          name: item.productName,
          barcode: product?.barcode,
          mxikCode: product?.mxikCode,
          packageCode: product?.packageCode,
          unit: item.unit,
          quantity: item.quantity,
          paid,
          discount: Math.max(0, roundMoney(item.price * item.quantity - paid)),
          markingCodes: item.markingCodes
        };
      });
      const problems = fiscalProblems(lines);
      if (problems.length) throw new Error(`${problems[0].name}: ${this.translation.translate(problems[0].key)}`);
      const receipt = await this.fiscal.sale({
        code: sale.receiptNo ?? sale.id,
        lines: toFiscalLines(lines, this.settingsService.vatRate()),
        payment: { cardTiyin: toTiyin(saleCardIn(sale)) },
        cashierName: sale.cashierName
      });
      await firstValueFrom(this.salesService.attachFiscal(sale.id, receipt));
      this.toast.success(this.translation.translate('fiscal.saleSentNow'));
    } catch (err) {
      console.error('Fiscal resend error:', err);
      this.toast.error(`${this.translation.translate('fiscal.saleFailed')}: ${fiscalErrorText(err as Error, (k) => this.translation.translate(k))}`);
    } finally {
      this.sendingFiscal.set(false);
    }
  }

  customerName(customerId: string): string {
    return this.customers().find((c) => c.id === customerId)?.name ?? customerId;
  }

  /** The register's own clock time as it sent it; its "Z" isn't UTC, so no time zone shift. */
  fiscalTime(dateTime: string): string {
    return dateTime.replace('T', ' ').replace(/(\.\d+)?Z$/, '');
  }

  printReceipt() {
    const sale = this.sale();
    if (!sale) return;
    // Separate route so the receipt's narrow @page print CSS stays isolated.
    window.open(`/sales/${sale.id}/receipt`, '_blank');
  }

  async openReturnDialog() {
    const sale = this.sale();
    if (!sale) return;

    // A debt sale: returned goods come off what the customer still owes for it.
    let debt: ReturnDialogData['debt'] = null;
    if ((sale.debtAmount ?? 0) > 0) {
      try {
        const found = await firstValueFrom(this.debtService.getDebtForSale(sale.id).pipe(take(1)));
        if (found) debt = { id: found.id, remainingAmount: found.remainingAmount };
      } catch (err) {
        console.error('Return: debt lookup failed', err);
      }
    }

    const data: ReturnDialogData = {
      sale,
      previousReturns: this.returns(),
      needsFiscalQr: this.fiscal.enabled() && !!sale.fiscal && !isFiscalQrUrl(sale.fiscal.qrCodeUrl),
      debt,
      customerName: sale.customerId ? this.customerName(sale.customerId) : undefined
    };
    this.dialog
      .open(ReturnDialogComponent, { width: '560px', maxWidth: '96vw', data })
      .afterClosed()
      .subscribe(async (result: ReturnDialogResult | undefined) => {
        if (!result) return;
        const approvedBy = await this.returnApproval(result);
        if (approvedBy === false) return;
        this.saveReturn(result, approvedBy ?? undefined);
      });
  }

  /**
   * Big returns by a role without price override need a manager's PIN (Settings →
   * till rules). Resolves with the approver, `null` when no approval is needed, or
   * `false` when it was needed and not given.
   */
  private async returnApproval(result: ReturnDialogResult): Promise<Approver | null | false> {
    const limit = this.settingsService.posPolicy().returnPinAbove;
    const value = result.refundAmount + (result.debtReduction ?? 0);
    if (!limit || value <= limit || roleCan(this.currentUser()?.role, 'pos.priceOverride')) return null;
    const approver = await firstValueFrom(
      this.dialog
        .open(PinDialogComponent, { width: '380px', data: { mode: 'verify', reason: this.translation.translate('pin.returnReason') } })
        .afterClosed()
    );
    return approver && approver !== true ? (approver as Approver) : false;
  }

  /**
   * Fiscal refund receipt for a sale that had a fiscal receipt: same MXIK / package as
   * the sale, the returned units' marking codes, and the money going back the way it is
   * actually paid out (cash or card). The original is named by the QR code scanned from
   * its paper receipt, unless the provider gave us the link at the time of sale.
   */
  private async fiscalRefund(sale: Sale, result: ReturnDialogResult): Promise<FiscalReceipt | undefined> {
    // Goods that only came off the debt move no money, so there is nothing to refund on the register.
    if (!this.fiscal.enabled() || !sale.fiscal || result.refundAmount <= 0) return undefined;
    const products = new Map((await firstValueFrom(this.productService.getProducts())).map((p) => [p.id, p]));
    const usedCodes = new Set(this.returns().flatMap((r) => r.items.flatMap((i) => i.markingCodes ?? [])));
    const lines: FiscalLineInput[] = result.items.map((item) => {
      const sold = sale.items.find((s) => s.productId === item.productId);
      const product = products.get(item.productId);
      const codes = (sold?.markingCodes ?? []).filter((c) => !usedCodes.has(c)).slice(0, Math.ceil(item.quantity));
      item.markingCodes = codes.length ? codes : undefined;
      return {
        productId: item.productId,
        name: item.productName,
        barcode: product?.barcode,
        mxikCode: product?.mxikCode,
        packageCode: product?.packageCode,
        unit: sold?.unit,
        quantity: item.quantity,
        paid: item.refund,
        discount: 0,
        markingCodes: codes.length ? codes : undefined
      };
    });
    const problems = fiscalProblems(lines);
    if (problems.length) throw new Error(`${problems[0].name}: ${this.translation.translate(problems[0].key)}`);
    return this.fiscal.refund({
      code: `${sale.receiptNo ?? sale.id}-R${this.returns().length + 1}`,
      lines: toFiscalLines(lines, this.settingsService.vatRate()),
      method: result.refundMethod === 'card' ? 'card' : 'cash',
      amountTiyin: toTiyin(result.refundAmount),
      originalQrCodeUrl: result.originalQrCodeUrl ?? sale.fiscal.qrCodeUrl,
      originalReceiptId: sale.fiscal.id,
      cashierName: this.currentUser()?.displayName
    });
  }

  private async saveReturn(result: ReturnDialogResult, approvedBy?: Approver) {
    const sale = this.sale();
    const user = this.currentUser();
    if (!sale) return;

    // Refunds are booked on the shift of whoever gives the money back, so their
    // Z-report nets the cash out of the drawer — which must hold that much cash.
    let shift: Shift | undefined;
    try {
      shift = user ? await firstValueFrom(this.shiftService.getOpenShiftForUser(user.uid).pipe(take(1))) : undefined;
      if (shift && result.refundMethod === 'cash' && result.refundAmount > 0) await this.shiftService.ensureCash(shift.id, result.refundAmount);
    } catch (err) {
      console.error('Return cash check error:', err);
      this.toast.error(insufficientCashMessage(err, (k) => this.translation.translate(k)) ?? this.translation.translate('messages.error'));
      return;
    }

    let fiscal: FiscalReceipt | undefined;
    try {
      fiscal = await this.fiscalRefund(sale, result);
    } catch (err) {
      this.toast.error(`${this.translation.translate('fiscal.refundFailed')}: ${fiscalErrorText(err as Error, (k) => this.translation.translate(k))}`);
      return;
    }

    this.salesService
      .createReturn({
        saleId: sale.id,
        ...(sale.receiptNo ? { receiptNo: sale.receiptNo } : {}),
        items: result.items,
        refundAmount: result.refundAmount,
        refundMethod: result.refundMethod,
        ...(result.reason || result.reasonCode
          ? { reason: [result.reasonCode ? this.translation.translate('returns.reasons.' + result.reasonCode) : '', result.reason].filter(Boolean).join(': ') }
          : {}),
        ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
        ...(approvedBy ? { approvedBy: { uid: approvedBy.uid, name: approvedBy.name } } : {}),
        ...(shift ? { shiftId: shift.id } : {}),
        ...(user ? { cashierId: user.uid, cashierName: user.displayName } : {}),
        ...(fiscal ? { fiscal } : {}),
        ...(result.debtId && result.debtReduction ? { debtId: result.debtId, debtReduction: result.debtReduction } : {})
      })
      .subscribe({
        next: () => this.toast.success(this.translation.translate('returns.saved')),
        error: (err) => {
          console.error('Create return error:', err);
          this.toast.error(this.translation.translate('messages.error'));
        }
      });
  }
}
