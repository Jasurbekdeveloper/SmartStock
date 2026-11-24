import { Injectable, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Observable, from, switchMap } from 'rxjs';
import { doc, setDoc } from 'firebase/firestore';
import { FIRESTORE } from '../firebase/firebase.providers';
import { fromDocRef } from '../firebase/firestore.utils';
import { AuthService } from './auth.service';
import { requireTenantId } from './tenant-data';
import { TenantService } from './tenant.service';
import { StoreFeatures, storeFeatures } from '../models/store-type';

/** Supported thermal-printer roll widths, in millimeters. Mirrors receipt.component.ts. */
import type { LabelSettings } from '../utils/labels';

export type ReceiptPaperWidth = '58' | '80';

/**
 * `settings/{tenantId}` — readable by the store's users (cashiers need VAT rate and
 * currency symbol at checkout in the POS), writable only by admin. Holds no secrets.
 */
export interface GeneralSettings {
  vatRate: number;
  /** true: shelf prices already contain VAT and it's only extracted on the receipt
   *  (standard for Uzbek retail). false: VAT is added on top at checkout. Missing on
   *  docs saved before this field existed — see DEFAULT_PRICES_INCLUDE_VAT. */
  pricesIncludeVat?: boolean;
  currencySymbol: string;
  storeName: string;
  storeAddress?: string;
  storePhone?: string;
  storeTaxId?: string;
  /** Telegram username (without @) shown on the public landing page. */
  storeTelegram?: string;
  /** Free text, e.g. "Du–Sha 8:00–19:00". */
  workingHours?: string;
  receiptPaperWidth: ReceiptPaperWidth;
  /** Free-text thank-you line printed at the bottom of every receipt. */
  receiptFooter?: string;
  /** Barcode label printing: size, and whether price / name / store name are printed. */
  labelSettings?: Partial<LabelSettings>;
  /** Whether sales go to the tax office through the fiscal cash register — the admin's
   *  switch for the whole store (each till still needs its own VCR set up). */
  fiscalPolicy?: Partial<FiscalPolicy>;
  /** Statistics and low-stock reports sent by the MarketHisob bot. */
  telegramReports?: Partial<TelegramReportSettings>;
  /** Till rules: stock, expired goods, discount limit. */
  posPolicy?: Partial<PosPolicy>;
}

export interface PosPolicy {
  /** Sell more than the stock shows (goods arrived but not yet entered). Off by default. */
  allowNegativeStock: boolean;
  /** Expired goods can't be sold by a cashier; a manager confirms each line. */
  blockExpired: boolean;
  /** Largest discount (% of the ticket) a role without price override may give. */
  cashierMaxDiscountPercent: number;
  /** A return worth more than this (so'm) by a role without price override needs a
   *  manager's PIN. 0 = never. */
  returnPinAbove: number;
  /** Low-stock threshold for new products that don't set their own (0 = none). */
  defaultMinQuantity: number;
  /** Deleting a line or clearing the ticket at the till needs a manager's PIN (cashiers). */
  lineDeletePin: boolean;
}

export const DEFAULT_POS_POLICY: PosPolicy = { allowNegativeStock: false, blockExpired: true, cashierMaxDiscountPercent: 10, returnPinAbove: 100000, defaultMinQuantity: 0, lineDeletePin: false };

export interface FiscalPolicy {
  /** Send receipts to the tax office at all. */
  send: boolean;
  /** Also send sales made on debt (qarz): the goods go on a sale receipt at once, each
   *  later repayment gets a credit receipt. */
  sendDebt: boolean;
}

export const DEFAULT_FISCAL_POLICY: FiscalPolicy = { send: true, sendDebt: true };

export interface TelegramReportSettings {
  daily: boolean;
  weekly: boolean;
  monthly: boolean;
  lowStock: boolean;
  /** Debts whose pay-by date has passed (every morning). */
  debtDue: boolean;
  /** Private messages to the store's admins who linked Telegram. */
  toAdmins: boolean;
  /** Telegram group the bot was added to (set by the bot itself). */
  groupChatId?: number | null;
  groupTitle?: string | null;
}

export const DEFAULT_TELEGRAM_REPORTS: TelegramReportSettings = {
  daily: true,
  weekly: true,
  monthly: true,
  lowStock: true,
  debtDue: true,
  toAdmins: true,
  groupChatId: null,
  groupTitle: null
};

/** Fallbacks used everywhere until an admin has saved `settings/general` for the first
 *  time (a brand-new store's very first admin visit, before the doc exists at all). */
export const DEFAULT_VAT_RATE = 0.12;
export const DEFAULT_PRICES_INCLUDE_VAT = true;
export const DEFAULT_CURRENCY_SYMBOL = "so'm";
export const DEFAULT_STORE_NAME = 'MarketHisob';
export const DEFAULT_RECEIPT_PAPER_WIDTH: ReceiptPaperWidth = '80';

/** `setDoc`, like `addDoc`, rejects explicit `undefined` values — optional fields left
 *  blank in the Settings form (e.g. store address) must simply be omitted rather than
 *  sent as `undefined`, so the merge write leaves any previously-saved value untouched. */
function stripUndefined<T extends Record<string, unknown>>(data: T): Partial<T> {
  const result: Partial<T> = { ...data };
  for (const key of Object.keys(result) as (keyof T)[]) {
    if (result[key] === undefined) delete result[key];
  }
  return result;
}

@Injectable({
  providedIn: 'root'
})
export class SettingsService {
  private firestore = inject(FIRESTORE);
  private authService = inject(AuthService);

  getGeneralSettings(): Observable<GeneralSettings | undefined> {
    return this.authService.currentUser$.pipe(
      switchMap((user) => fromDocRef<GeneralSettings>(
        doc(this.firestore, 'settings', user?.tenantId || 'general')
      ))
    );
  }

  /** `setDoc(..., {merge: true})` rather than `updateDoc` — the doc may not exist yet
   *  (first-ever admin visit to the Settings page), and `updateDoc` would reject that. */
  updateGeneralSettings(data: Partial<GeneralSettings>): Observable<void> {
    return from(setDoc(doc(this.firestore, 'settings', requireTenantId(this.authService)), stripUndefined(data), { merge: true }));
  }

  /** Live, app-wide read of `settings/general`, kept as a signal here (rather than only
   *  an Observable) so services/pipes that aren't components — e.g. `CurrencyDisplayPipe`
   *  — can synchronously read the latest value. `undefined` until the first snapshot
   *  arrives, or forever if the doc has never been saved. */
  private generalSettings = toSignal(this.getGeneralSettings(), { initialValue: undefined });

  /** Dynamic currency suffix used app-wide, falling back to "so'm" until Settings has
   *  been saved at least once. */
  currencySymbol = computed(() => this.generalSettings()?.currencySymbol || DEFAULT_CURRENCY_SYMBOL);

  vatRate = computed(() => this.generalSettings()?.vatRate ?? DEFAULT_VAT_RATE);

  pricesIncludeVat = computed(() => this.generalSettings()?.pricesIncludeVat ?? DEFAULT_PRICES_INCLUDE_VAT);

  storeName = computed(() => this.generalSettings()?.storeName || DEFAULT_STORE_NAME);

  fiscalPolicy = computed<FiscalPolicy>(() => ({ ...DEFAULT_FISCAL_POLICY, ...(this.generalSettings()?.fiscalPolicy ?? {}) }));

  telegramReports = computed<TelegramReportSettings>(() => ({ ...DEFAULT_TELEGRAM_REPORTS, ...(this.generalSettings()?.telegramReports ?? {}) }));

  private tenantService = inject(TenantService);

  /** What the store's type switches on (super admin sets the type). */
  features = computed<StoreFeatures>(() => storeFeatures(this.tenantService.tenant()?.storeType));

  /** Defaults ← the store type's defaults ← what the store saved. */
  posPolicy = computed<PosPolicy>(() => ({
    ...DEFAULT_POS_POLICY,
    blockExpired: this.features().blockExpired,
    ...(this.generalSettings()?.posPolicy ?? {})
  }));
}
