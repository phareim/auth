// CORS as other *.phareim.no apps meet it on the wire: server/middleware/cors.ts
// in front of the real routes. The origin rule itself is in tests/cors.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { call, readerJson } from './nitro.ts'

const CORS = [
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-max-age',
]

function corsHeaders(response: Response): Record<string, string | null> {
  return Object.fromEntries(CORS.map((name) => [name, response.headers.get(name)]))
}

test('an API answer reflects a phareim.no origin with credentials', async () => {
  for (const origin of ['https://phareim.no', 'https://do.phareim.no']) {
    const session = await call('/api/session', { headers: { origin } })
    assert.equal(session.response.status, 200)
    assert.equal(session.response.headers.get('vary'), 'Origin')
    assert.deepEqual(corsHeaders(session.response), {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': null,
      'access-control-allow-headers': null,
      'access-control-max-age': null,
    })

    const signOut = await call('/api/sign-out', { method: 'POST', headers: { origin } }, () => readerJson({ success: true }))
    assert.equal(signOut.response.status, 200)
    assert.equal(signOut.response.headers.get('access-control-allow-origin'), origin)
    assert.equal(signOut.response.headers.get('access-control-allow-credentials'), 'true')
  }
})

test('any other origin gets the answer without CORS headers', async () => {
  for (const origin of ['https://evil.com', 'http://phareim.no', 'https://phareim.no.evil.com', 'null']) {
    const { response } = await call('/api/session', { headers: { origin } })
    assert.equal(response.status, 200, origin)
    assert.equal(response.headers.get('vary'), 'Origin', origin)
    assert.deepEqual(corsHeaders(response), Object.fromEntries(CORS.map((name) => [name, null])), origin)
  }
})

test('a preflight from a phareim.no origin is 204 with the methods, the header and a max-age', async () => {
  for (const path of ['/api/session', '/api/sign-out', '/api/sign-in']) {
    const { response, calls } = await call(path, {
      method: 'OPTIONS',
      headers: { origin: 'https://phareim.no', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    })
    assert.equal(response.status, 204, path)
    assert.equal(await response.text(), '')
    assert.equal(response.headers.get('vary'), 'Origin')
    assert.deepEqual(corsHeaders(response), {
      'access-control-allow-origin': 'https://phareim.no',
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600',
    })
    assert.deepEqual(calls, [], 'a preflight never reaches Reader')
  }
})

test('a preflight from any other origin is 204 with no allowance', async () => {
  const { response, calls } = await call('/api/sign-in', {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.com', 'access-control-request-method': 'POST' },
  })
  assert.equal(response.status, 204)
  assert.deepEqual(corsHeaders(response), Object.fromEntries(CORS.map((name) => [name, null])))
  assert.deepEqual(calls, [])
})
