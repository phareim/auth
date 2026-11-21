// The seam to Reader: what auth-web sends to reader-service's /api/auth/* and
// what it hands back to the browser. Reader's answers here are hand-written
// from the README's API table; the live service is never called.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { call, readerJson } from './nitro.ts'

const USER = { id: 'u1', email: 'ada@example.com', name: 'Ada', image: null }
const SESSION_COOKIE =
  'session_token=abc.def; Max-Age=2592000; Domain=.phareim.no; Path=/; Expires=Mon, 21 Dec 2026 18:00:00 GMT; HttpOnly; Secure; SameSite=Lax'
const CLEARED_COOKIE =
  'session_token=; Max-Age=0; Domain=.phareim.no; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax'
const JSON_TYPE = { 'content-type': 'application/json' }

function post(body: unknown, headers: Record<string, string> = JSON_TYPE): RequestInit {
  return { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }
}

test('session: GET to Reader with the browser cookies and client IP; { user } only comes back', async () => {
  const { response, calls } = await call(
    '/api/session',
    { headers: { cookie: 'session_token=abc.def; other=1', 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'x' } },
    () => readerJson({ user: USER, features: { admin: true } }),
  )
  assert.deepEqual(calls, [{
    url: 'https://reader.phareim.no/api/auth/session',
    method: 'GET',
    headers: { accept: 'application/json', cookie: 'session_token=abc.def; other=1', 'cf-connecting-ip': '203.0.113.7' },
    body: '',
  }])
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { user: USER })
})

test('session: nobody signed in is { user: null }', async () => {
  for (const answer of [{ user: null, features: {} }, {}]) {
    const { response } = await call('/api/session', {}, () => readerJson(answer))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { user: null })
  }
})

test('sign-in: POSTs email and password only; status, body and each Set-Cookie come back', async () => {
  const { response, calls } = await call(
    '/api/sign-in',
    post({ email: 'ada@example.com', password: 'correct horse 1', inviteCode: 'x', role: 'admin' }),
    () => readerJson({ user: USER }, 200, [SESSION_COOKIE, 'second=1; Path=/; HttpOnly']),
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.url, 'https://reader.phareim.no/api/auth/sign-in')
  assert.equal(calls[0]!.method, 'POST')
  assert.deepEqual(calls[0]!.headers, { accept: 'application/json', 'content-type': 'application/json' })
  assert.deepEqual(JSON.parse(calls[0]!.body), { email: 'ada@example.com', password: 'correct horse 1' })

  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  // One by one: a joined header would break on the comma in Expires.
  assert.deepEqual(response.headers.getSetCookie(), [SESSION_COOKIE, 'second=1; Path=/; HttpOnly'])
  assert.deepEqual(await response.json(), { user: USER })
})

test('sign-up: POSTs email, password, name and inviteCode only', async () => {
  const { response, calls } = await call(
    '/api/sign-up',
    post({ email: 'ada@example.com', password: 'correct horse 1', name: 'Ada', inviteCode: 'the phrase', role: 'admin' }),
    () => readerJson({ user: USER }, 200, [SESSION_COOKIE]),
  )
  assert.equal(calls[0]!.url, 'https://reader.phareim.no/api/auth/sign-up')
  assert.equal(calls[0]!.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0]!.body), {
    email: 'ada@example.com', password: 'correct horse 1', name: 'Ada', inviteCode: 'the phrase',
  })
  assert.equal(response.status, 200)
  assert.deepEqual(response.headers.getSetCookie(), [SESSION_COOKIE])
  assert.deepEqual(await response.json(), { user: USER })
})

test('sign-out: POST without a body, with the cookies; the cleared cookie comes back', async () => {
  // The page sends a JSON `{}`; other apps send no body at all. Both reach Reader bodyless.
  for (const init of [
    { method: 'POST', headers: { cookie: 'session_token=abc.def' } },
    { method: 'POST', headers: { cookie: 'session_token=abc.def', ...JSON_TYPE }, body: '{}' },
  ]) {
    const { response, calls } = await call('/api/sign-out', init, () => readerJson({ success: true }, 200, [CLEARED_COOKIE]))
    assert.deepEqual(calls, [{
      url: 'https://reader.phareim.no/api/auth/sign-out',
      method: 'POST',
      headers: { accept: 'application/json', cookie: 'session_token=abc.def' },
      body: '',
    }])
    assert.equal(response.status, 200)
    assert.deepEqual(response.headers.getSetCookie(), [CLEARED_COOKIE])
    assert.deepEqual(await response.json(), { success: true })
  }
})

test("Reader's errors keep their status and are trimmed to { statusCode, statusMessage }", async () => {
  const cases: [number, Record<string, unknown>, string][] = [
    [401, { statusCode: 401, statusMessage: 'Invalid email or password', stack: ['at secret'], data: { hint: 1 } }, 'Invalid email or password'],
    [429, { statusCode: 429, statusMessage: 'Too many attempts. Try again later.' }, 'Too many attempts. Try again later.'],
    [400, { message: 'Password too short' }, 'Password too short'],
    [500, {}, 'Something went wrong'],
  ]
  for (const [status, body, statusMessage] of cases) {
    const { response } = await call('/api/sign-in', post({ email: 'a@b.no', password: 'x' }), () => readerJson(body, status))
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), { statusCode: status, statusMessage })
  }
})

test('sign-in and sign-up take JSON only: anything else is 415 and never reaches Reader', async () => {
  for (const path of ['/api/sign-in', '/api/sign-up']) {
    for (const init of [
      post('email=a%40b.no&password=x', { 'content-type': 'application/x-www-form-urlencoded' }),
      post('{"email":"a@b.no","password":"x"}', { 'content-type': 'text/plain' }),
      post('{"email":"a@b.no","password":"x"}', {}),
    ]) {
      const { response, calls } = await call(path, init)
      assert.equal(response.status, 415)
      assert.deepEqual(await response.json(), { statusCode: 415, statusMessage: 'Send JSON' })
      assert.deepEqual(calls, [])
    }
  }
})

test('a JSON content type with a charset counts as JSON', async () => {
  const { response, calls } = await call(
    '/api/sign-in',
    post({ email: 'a@b.no', password: 'x' }, { 'content-type': 'application/json; charset=utf-8' }),
    () => readerJson({ user: USER }),
  )
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(calls[0]!.body), { email: 'a@b.no', password: 'x' })
})

test('a JSON body that is not an object reaches Reader as {} for Reader to refuse', async () => {
  for (const body of ['{broken', '[1, 2]', '"text"', '']) {
    const { response, calls } = await call(
      '/api/sign-in',
      { method: 'POST', headers: JSON_TYPE, body: body || undefined },
      () => readerJson({ statusCode: 400, statusMessage: 'Email and password are required' }, 400),
    )
    assert.equal(calls[0]!.body, '{}', body)
    assert.equal(response.status, 400)
  }
})

test('Reader unreachable, or answering something that is not JSON, is a 502', async () => {
  const down = await call('/api/session', {}, () => { throw new Error('connection refused') })
  assert.equal(down.response.status, 502)
  assert.equal(down.response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await down.response.json(), { statusCode: 502, statusMessage: "Can't reach Reader right now" })

  const html = await call('/api/session', {}, () => new Response('<html>Bad gateway</html>', { status: 500, headers: { 'content-type': 'text/html' } }))
  assert.equal(html.response.status, 502)
  assert.deepEqual(await html.response.json(), { statusCode: 502, statusMessage: 'Reader answered with something unexpected' })
})

test('without the service binding (nuxt dev) the same URL is fetched and the client IP is left out', async (t) => {
  const seen: { url: string; headers: Record<string, string> }[] = []
  t.mock.method(globalThis, 'fetch', async (request: Request) => {
    seen.push({ url: request.url, headers: Object.fromEntries(request.headers) })
    return readerJson({ user: USER })
  })
  const { response, calls } = await call(
    '/api/session',
    { headers: { cookie: 'session_token=abc.def', 'cf-connecting-ip': '203.0.113.7' } },
    undefined,
    { binding: false },
  )
  assert.deepEqual(calls, [])
  assert.deepEqual(seen, [{
    url: 'https://reader.phareim.no/api/auth/session',
    headers: { accept: 'application/json', cookie: 'session_token=abc.def' },
  }])
  assert.deepEqual(await response.json(), { user: USER })
})
