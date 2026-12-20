/** `Intl`, not `CurrencyPipe`, which would pull `@angular/common` into the initial bundle. */
export function formatMoney(amount: number, currency: string, decimals = 2): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: decimals,
  }).format(amount);
}
