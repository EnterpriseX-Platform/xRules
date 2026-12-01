// One Ajv for API schemas: all errors, formats that API fields use (no ajv-formats in the backend image).
import Ajv from 'ajv';

export const apiAjv = new Ajv({ allErrors: true, strict: false });
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
apiAjv.addFormat('date', DATE);
apiAjv.addFormat('date-time', (s: string) => /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.test(s) && !isNaN(Date.parse(s)));
apiAjv.addFormat('time', /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i);
apiAjv.addFormat('email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/);
apiAjv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
apiAjv.addFormat('uri', (s: string) => { try { new URL(s); return true; } catch { return false; } });
for (const f of ['int32', 'int64', 'float', 'double', 'byte', 'binary', 'password']) apiAjv.addFormat(f, () => true);

const cache = new Map<string, any>();
/** Compiled validator for a schema (cached by its JSON). */
export function validatorFor(schema: any) {
  const k = JSON.stringify(schema);
  let v = cache.get(k);
  if (!v) { v = apiAjv.compile(schema); if (cache.size > 500) cache.clear(); cache.set(k, v); }
  return v;
}
