import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { describe, expect, it, vi } from 'vitest';
import { ReturnDialogComponent, ReturnDialogData } from './return-dialog.component';
import { Sale } from '../../../core/services/sales.service';

const sale = {
  id: 's1',
  total: 10000,
  items: [{ productId: 'p1', productName: 'Sut', quantity: 2, price: 5000, total: 10000, finalTotal: 10000 }]
} as unknown as Sale;

function dialog(needsFiscalQr: boolean) {
  const close = vi.fn();
  const data: ReturnDialogData = { sale, previousReturns: [], needsFiscalQr };
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: { close } }
    ]
  });
  const component = TestBed.runInInjectionContext(() => new ReturnDialogComponent());
  component.setQty(0, 1);
  component.reasonCode.set('defect');
  return { component, close };
}

describe('ReturnDialogComponent reason', () => {
  it('needs a reason, and a written one for "other"', () => {
    const { component } = dialog(false);
    component.reasonCode.set(null);
    expect(component.canSubmit()).toBe(false);
    component.reasonCode.set('other');
    expect(component.canSubmit()).toBe(false);
    component.reason.set('Qadoq ochilgan');
    expect(component.canSubmit()).toBe(true);
  });
});

describe('ReturnDialogComponent fiscal QR', () => {
  it('waits for the QR code of the paper receipt when the refund is fiscal', () => {
    const { component, close } = dialog(true);
    expect(component.canSubmit()).toBe(false);
    component.submit();
    expect(close).not.toHaveBeenCalled();

    component.fiscalQr.set('***');
    expect(component.canSubmit()).toBe(false);

    component.fiscalQr.set(' https://ofd.soliq.uz/check?t=VG1 ');
    expect(component.canSubmit()).toBe(true);
    component.submit();
    expect(close.mock.calls[0][0].originalQrCodeUrl).toBe('https://ofd.soliq.uz/check?t=VG1');
  });

  it('asks for nothing when the refund is not fiscal', () => {
    const { component, close } = dialog(false);
    expect(component.canSubmit()).toBe(true);
    component.submit();
    expect(close.mock.calls[0][0]).not.toHaveProperty('originalQrCodeUrl');
  });
});

describe('ReturnDialogComponent debt sale', () => {
  const debtSale = {
    id: 's2',
    total: 1_800_000,
    debtAmount: 1_800_000,
    customerId: 'c1',
    items: [{ productId: 'p1', productName: 'Areston', quantity: 1, price: 1_800_000, total: 1_800_000, finalTotal: 1_800_000 }]
  } as unknown as Sale;

  function open(remainingAmount: number) {
    const close = vi.fn();
    const data: ReturnDialogData = { sale: debtSale, previousReturns: [], debt: { id: 'd1', remainingAmount } };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close } }
      ]
    });
    const component = TestBed.runInInjectionContext(() => new ReturnDialogComponent());
    component.setQty(0, 1);
    component.reasonCode.set('defect');
    return { component, close };
  }

  it('takes an unpaid sale off the debt instead of blocking the return', () => {
    const { component, close } = open(1_800_000);
    expect(component.split()).toEqual({ goods: 1_800_000, debtReduction: 1_800_000, refund: 0 });
    expect(component.canSubmit()).toBe(true);
    component.submit();
    expect(close.mock.calls[0][0]).toMatchObject({ refundAmount: 0, debtId: 'd1', debtReduction: 1_800_000 });
  });

  it('gives back what was repaid after clearing the rest of the debt', () => {
    const { component } = open(1_300_000);
    expect(component.paidLeft).toBe(500_000);
    expect(component.split()).toEqual({ goods: 1_800_000, debtReduction: 1_300_000, refund: 500_000 });
  });
});
