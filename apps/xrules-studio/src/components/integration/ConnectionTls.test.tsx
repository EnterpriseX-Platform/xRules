// npx tsx --test src/components/integration/ConnectionTls.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { checksServer, ConnectionTls } from './ConnectionTls';

(globalThis as any).React = React;
const text = (type: string, values: any, o: any = {}) => renderToStaticMarkup(<ConnectionTls type={type} values={values} wasOn={false} keyStored={false} passStored={false} set={() => {}} {...o} />);

test('who checks the server, as the server works it out', () => {
  assert.equal(checksServer({ ssl: true }, false), true, 'TLS that is turned on now'); assert.equal(checksServer({ ssl: true }, true), false, 'a stored connection goes on as it was');
  assert.equal(checksServer({ ssl: true, ca: 'x' }, true), true); assert.equal(checksServer({ url: 'postgres://h' }, true), true); assert.equal(checksServer({ ssl: true, ca: 'x', verifyCert: false }, true), false); assert.equal(checksServer({ verifyCert: 'true' }, true), true);
});
test('certificates are asked for when they can be used', () => {
  assert.doesNotMatch(text('postgres', {}), /CA certificate|Check the certificate/); assert.match(text('postgres', { ssl: true }), /Check the certificate of the server[\s\S]*CA certificate/);
  const http = text('http', {}); assert.match(http, /CA certificate/); assert.doesNotMatch(http, /Encrypt the connection|Check the certificate|Private key/);
  assert.match(text('http', { clientCert: 'x' }, { keyStored: true }), /Private key \(PEM\), stored/);
});
