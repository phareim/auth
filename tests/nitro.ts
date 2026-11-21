// Runs the real server/ files under node --test, without a build and without
// the network. Three things Nitro does at build time are done here by hand:
// its auto-imports (h3 and server/utils) become globals, `~/` resolves to the
// repo root, and the routes are mounted from the file names
// (session.get.ts → GET /api/session). Reader is a hand-written stand-in on
// the READER service binding; nothing here calls the live service.
import { registerHooks } from 'node:module'
import { readdirSync } from 'node:fs'
import * as h3 from 'h3'

const root = new URL('../', import.meta.url)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('~/')) {
      return nextResolve(new URL(`${specifier.slice(2)}.ts`, root).href, context)
    }
    return nextResolve(specifier, context)
  },
})

Object.assign(globalThis, h3)
Object.assign(globalThis, await import('../server/utils/reader.ts'))

const app = h3.createApp()
const router = h3.createRouter()

for (const file of readdirSync(new URL('server/middleware/', root)).sort()) {
  app.use((await import(new URL(`server/middleware/${file}`, root).href)).default)
}
for (const file of readdirSync(new URL('server/api/', root)).sort()) {
  const [name, method] = file.replace(/\.ts$/, '').split('.')
  const handler = (await import(new URL(`server/api/${file}`, root).href)).default
  ;(router as any)[method ?? 'use'](`/api/${name}`, handler)
}
app.use(router)

const handle = h3.toWebHandler(app)

export const ORIGIN = 'https://auth.phareim.no'

/** What Reader was sent. */
export interface ReaderCall {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

export type Reader = (request: Request) => Response | Promise<Response>

/**
 * One request to auth-web's API with `reader` standing in for reader-service.
 * `binding: false` is `nuxt dev`: no service binding, so callReader falls back
 * to global fetch (which the test must mock).
 */
export async function call(
  path: string,
  init: RequestInit = {},
  reader: Reader = () => Response.json({ user: null }),
  { binding = true }: { binding?: boolean } = {},
): Promise<{ response: Response; calls: ReaderCall[] }> {
  const calls: ReaderCall[] = []
  const READER = {
    async fetch(request: Request) {
      calls.push({
        url: request.url,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: await request.clone().text(),
      })
      return reader(request)
    },
  }
  const context = binding ? { cloudflare: { env: { READER } } } : {}
  const response = await handle(new Request(ORIGIN + path, init), context)
  return { response, calls }
}

/** A Reader answer with one Set-Cookie header per cookie, as Reader sends them. */
export function readerJson(body: unknown, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({ 'content-type': 'application/json' })
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(JSON.stringify(body), { status, headers })
}
