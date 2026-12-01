// Dates and numbers follow the organization's locale (Organization settings › General), not a fixed one.
let LOCALE = 'en-GB';
let CURRENCY = '';
export const appLocale = () => LOCALE;
export const appCurrency = () => CURRENCY;
export function setAppLocale(locale?: string | null, currency?: string | null) { if (locale) LOCALE = locale; if (currency !== undefined && currency !== null) CURRENCY = currency; }
