// The page's flow (composables/useAuthFlow.ts) from the address bar to the
// point where the browser leaves: which redirects are followed, what is sent,
// what the visitor is told. Nuxt's useState/useRequestURL are small stand-ins,
// fetch goes to the real server routes (tests/nitro.ts) with a hand-written
// Reader behind them, and window.location.assign only records.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computed, ref, type Ref } from 'vue'
import { call, readerJson, ORIGIN, type Reader, type ReaderCall } from './nitro.ts'

const USER = { id: 'u1', email: 'ada@example.com', name: 'Ada', image: null }
const REFUSED = () => readerJson({ statusCode: 401, statusMessage: 'Invalid email or password' }, 401)

let pageUrl = new URL(ORIGIN)
let state = new Map<string, Ref<unknown>>()
let left: string[] = []
let reader: Reader = () => readerJson({ user: null })
let readerCalls: ReaderCall[] = []

Object.assign(globalThis, {
  computed,
  useRequestURL: () => pageUrl,
  useState: (key: string, init: () => unknown) => {
    if (!state.has(key)) state.set(key, ref(init()))
    return state.get(key)
  },
  window: { location: { assign: (url: string) => left.push(url) } },
  // The page's fetch('/api/…') lands on the real routes; they see `reader` on the binding.
  fetch: async (path: string, init?: RequestInit) => {
    const { response, calls } = await call(path, init, (request) => reader(request))
    readerCalls.push(...calls)
    return response
  },
})

const { useAuthFlow } = await import('../composables/useAuthFlow.ts')

/** Opens the page at `path`; Reader answers with `answer` from then on. */
function open(path: string, answer: Reader = () => readerJson({ user: null })) {
  pageUrl = new URL(path, ORIGIN)
  state = new Map()
  left = []
  reader = answer
  readerCalls = []
  return useAuthFlow()
}

const redirect = (url: string) => `/?redirect=${encodeURIComponent(url)}`

test('a session and a phareim.no redirect: the browser goes straight on', async () => {
  const flow = open(redirect('https://do.phareim.no/today?x=1#top'), () => readerJson({ user: USER }))
  assert.equal(flow.targetHost.value, 'do.phareim.no')
  await flow.checkSession()
  assert.deepEqual(left, ['https://do.phareim.no/today?x=1#top'])
  assert.equal(flow.stage.value, 'leaving')
})

test('a session and no usable redirect: stays and says who is signed in', async () => {
  for (const path of ['/', redirect('https://evil.com/'), redirect('http://do.phareim.no/'), redirect('/feeds'), redirect('//evil.com/'), redirect('javascript:alert(1)')]) {
    const flow = open(path, () => readerJson({ user: USER }))
    assert.equal(flow.target.value, null, path)
    assert.equal(flow.targetHost.value, null, path)
    await flow.checkSession()
    assert.deepEqual(left, [], path)
    assert.equal(flow.stage.value, 'signed-in', path)
    assert.equal(flow.displayName.value, 'Ada')
  }
})

test('no session, or Reader out of reach: the form stays up', async () => {
  for (const answer of [() => readerJson({ user: null }), () => { throw new Error('down') }]) {
    const flow = open(redirect('https://do.phareim.no/'), answer)
    await flow.checkSession()
    assert.equal(flow.stage.value, 'form')
    assert.equal(flow.user.value, null)
    assert.deepEqual(left, [])
  }
})

test('sign-in sends email and password, then leaves for the redirect', async () => {
  const flow = open(redirect('https://reader.phareim.no/feeds'), () => readerJson({ user: USER }))
  Object.assign(flow.fields.value, { email: 'ada@example.com', password: 'correct horse 1' })
  await flow.submit()
  assert.equal(readerCalls.length, 1)
  assert.equal(readerCalls[0]!.url, 'https://reader.phareim.no/api/auth/sign-in')
  assert.deepEqual(JSON.parse(readerCalls[0]!.body), { email: 'ada@example.com', password: 'correct horse 1' })
  assert.deepEqual(left, ['https://reader.phareim.no/feeds'])
  assert.equal(flow.stage.value, 'leaving')
  assert.equal(flow.fields.value.password, '', 'the password does not stay in page state')
  assert.equal(flow.busy.value, false)
})

test('sign-in with an unsafe redirect signs in and stays', async () => {
  const flow = open(redirect('https://phareim.no.evil.com/'), () => readerJson({ user: USER }))
  Object.assign(flow.fields.value, { email: 'ada@example.com', password: 'correct horse 1' })
  await flow.submit()
  assert.deepEqual(left, [])
  assert.equal(flow.stage.value, 'signed-in')
  assert.deepEqual(flow.user.value, USER)
})

test("a refused sign-in shows Reader's message and goes nowhere", async () => {
  const flow = open(redirect('https://do.phareim.no/'), REFUSED)
  Object.assign(flow.fields.value, { email: 'ada@example.com', password: 'wrong' })
  await flow.submit()
  assert.equal(flow.error.value, 'Invalid email or password')
  assert.equal(flow.stage.value, 'form')
  assert.equal(flow.fields.value.password, 'wrong', 'kept for another try')
  assert.equal(flow.busy.value, false)
  assert.deepEqual(left, [])
})

test('Reader out of reach on submit: the visitor is told', async () => {
  const flow = open('/', () => { throw new Error('down') })
  Object.assign(flow.fields.value, { email: 'ada@example.com', password: 'correct horse 1' })
  await flow.submit()
  assert.equal(flow.error.value, "Can't reach Reader right now")
  assert.equal(flow.stage.value, 'form')
})

test('?mode=signup opens sign-up, which sends name and invite phrase too', async () => {
  const flow = open('/?mode=signup', () => readerJson({ user: USER }))
  assert.equal(flow.mode.value, 'signup')
  Object.assign(flow.fields.value, { name: '', email: 'ada@example.com', password: 'correct horse 1', inviteCode: 'the phrase' })
  await flow.submit()
  assert.equal(readerCalls[0]!.url, 'https://reader.phareim.no/api/auth/sign-up')
  // An empty name is left out, not sent as "".
  assert.deepEqual(JSON.parse(readerCalls[0]!.body), { email: 'ada@example.com', password: 'correct horse 1', inviteCode: 'the phrase' })
  assert.equal(flow.stage.value, 'signed-in')
  assert.equal(flow.fields.value.inviteCode, '')
})

test('sign-out goes back to the sign-in form; a failed sign-out says so and stays', async () => {
  const flow = open('/?mode=signup', () => readerJson({ user: USER }))
  await flow.checkSession()
  assert.equal(flow.stage.value, 'signed-in')

  reader = () => readerJson({ statusCode: 500, statusMessage: 'Sign-out failed' }, 500)
  await flow.signOut()
  assert.equal(flow.error.value, 'Sign-out failed')
  assert.equal(flow.stage.value, 'signed-in')

  reader = () => readerJson({ success: true })
  await flow.signOut()
  assert.equal(readerCalls.at(-1)!.url, 'https://reader.phareim.no/api/auth/sign-out')
  assert.equal(flow.error.value, null)
  assert.equal(flow.stage.value, 'form')
  assert.equal(flow.mode.value, 'signin')
  assert.equal(flow.user.value, null)
})

test('the theme follows ?theme=, then the redirect, and the toggle flips it', () => {
  assert.equal(open('/').theme.value, 'neon')
  assert.equal(open(redirect('https://do.phareim.no/')).theme.value, 'paper')
  const flow = open(`${redirect('https://do.phareim.no/')}&theme=neon`)
  assert.equal(flow.theme.value, 'neon')
  flow.toggleTheme()
  assert.equal(flow.theme.value, 'paper')
})

test('game signup posts only the handle and password to the portal and returns there', async () => {
  const flow = open('/?game=1&mode=signup&redirect=https://reader.phareim.no/')
  const savedFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = async (url, init) => {
    calls.push(String(url))
    assert.equal(init?.credentials, 'include')
    assert.deepEqual(JSON.parse(String(init?.body)), { username: 'Player_1', password: 'a long password 1' })
    return Response.json({ user: { game: true } })
  }
  try {
    Object.assign(flow.fields.value, { name: ' Player_1 ', password: 'a long password 1' })
    await flow.submit()
    assert.deepEqual(calls, ['https://phareim.no/api/game/sign-up'])
    assert.deepEqual(left, ['https://phareim.no/'])
    assert.equal(readerCalls.length, 0)
  } finally { globalThis.fetch = savedFetch }
})
