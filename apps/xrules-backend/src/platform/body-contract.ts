// The body of an API that takes it flat or nested (utils/body-shape.ts), for whoever answers its callers: the gateway and "Try it".
import { fitBody, shapeOf, takesBoth, type Problem, type Shape } from '../utils/body-shape.js';

export type Fitter = (body: any, params: Record<string, any>) => Promise<{ body: any } | { problems: Problem[] }>;
// the shape of a product's fields, kept as long as the routing table that holds them
const ofProduct = new WeakMap<object, Shape | null>();

/** null for an API that takes the body as it is sent: it costs nothing there. In the decision gateway the fields are those of the product asked for. */
export function fitterOf(projectId: string, requestSchema: any, components: any): Fitter | null {
  if (!takesBoth(requestSchema)) return null;
  if (requestSchema['x-products']) return async (body, params) => {
    const { routes } = await import('./gateway-flow.js');
    const asked = String(params.product ?? body?.product ?? '').trim().toLowerCase(); const schema = (await routes(projectId)).get(asked)?.requestSchema;
    if (!schema || typeof schema !== 'object') return { body };                                         // the flow says which products there are
    let shape = ofProduct.get(schema); if (shape === undefined) ofProduct.set(schema, shape = shapeOf(schema));
    return shape ? fitBody(shape, body, ['product', ...Object.keys(params)]) : { body };
  };
  const shape = shapeOf(requestSchema, components || {});
  return shape && (async (body, params) => fitBody(shape, body, Object.keys(params)));
}
/** The 400 of a body that cannot be put into shape, as the one for a body that does not match its schema. */
export const notInShape = (problems: Problem[], before = '') => ({ error: { code: 'INVALID_REQUEST', message: `The request has ${problems.length} field error${problems.length === 1 ? '' : 's'}`, details: problems.map(p => ({ ...p, field: before + p.field, keyword: 'shape' })) } });
