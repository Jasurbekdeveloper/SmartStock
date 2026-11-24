/** Turns a product-save failure into a message key + the code that clashed.
 *  `ProductService` throws `PRODUCT_LIMIT_REACHED` and `DUPLICATE_CODE:<code>`. */
export function productSaveError(err: unknown): { key: string; code?: string } {
  const message = (err as Error)?.message ?? '';
  if (message === 'PRODUCT_LIMIT_REACHED') return { key: 'subscription.productLimitReached' };
  if (message.startsWith('DUPLICATE_CODE:')) return { key: 'products.duplicateCode', code: message.slice('DUPLICATE_CODE:'.length) };
  return { key: 'messages.error' };
}

/** Same, already translated (`translate` is the app's TranslationService.translate). */
export function productSaveErrorText(err: unknown, translate: (key: string) => string): string {
  const { key, code } = productSaveError(err);
  return translate(key).replace('{{code}}', code ?? '');
}
