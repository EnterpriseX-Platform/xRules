// The sentence a failed call is shown with. The server says why in its own words; a proxy in front of it may answer without any.
const PLAIN: Record<number, string> = {
  403: 'You may not do this here',
  409: 'It was not changed: something else uses it or changed it. Open the page again and look at what is there now',
};
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function errorText(body: any, status: number): string {
  return text(body?.error?.message) || text(body?.error) || text(body?.message) || PLAIN[status] || `The server answered with an error (${status})`;
}
