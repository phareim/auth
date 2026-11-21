import { test } from 'node:test'
import assert from 'node:assert/strict'
import { safeRedirect } from '../lib/redirect.ts'

test('keeps https URLs on phareim.no and its subdomains', () => {
  assert.equal(safeRedirect('https://phareim.no/'), 'https://phareim.no/')
  assert.equal(safeRedirect('https://reader.phareim.no/feeds?x=1#top'), 'https://reader.phareim.no/feeds?x=1#top')
  assert.equal(safeRedirect('https://a.b.phareim.no'), 'https://a.b.phareim.no/')
})

test('drops other hosts, other schemes and look-alikes', () => {
  assert.equal(safeRedirect('https://evil.com/'), null)
  assert.equal(safeRedirect('http://reader.phareim.no/'), null)
  assert.equal(safeRedirect('https://phareim.no.evil.com/'), null)
  assert.equal(safeRedirect('https://evilphareim.no/'), null)
  assert.equal(safeRedirect('https://reader.phareim.no@evil.com/'), null)
  assert.equal(safeRedirect('javascript:alert(1)'), null)
  assert.equal(safeRedirect('data:text/html,hi'), null)
})

test('URL-parser tricks cannot move the host off phareim.no', () => {
  // A backslash is a slash in an https URL: the host stays reader, the rest is path.
  assert.equal(safeRedirect('https://reader.phareim.no\\@evil.com/'), 'https://reader.phareim.no/@evil.com/')
  assert.equal(safeRedirect('https:\\\\evil.com\\.phareim.no'), null)
  // Tabs and newlines are stripped before parsing, so they can't hide a host.
  assert.equal(safeRedirect('https://reader.phareim.no\t.evil.com/'), null)
  assert.equal(safeRedirect('https://re\nader.phareim.no/'), 'https://reader.phareim.no/')
  // Percent-encoded dots and the ideographic full stop decode into the host.
  assert.equal(safeRedirect('https://phareim.no%2eevil.com/'), null)
  assert.equal(safeRedirect('https://reader.phareim.no。evil.com/'), null)
  // The host ends at the first /, ? or #.
  assert.equal(safeRedirect('https://evil.com/.phareim.no'), null)
  assert.equal(safeRedirect('https://evil.com?.phareim.no'), null)
  assert.equal(safeRedirect('https://evil.com#.phareim.no'), null)
  assert.equal(safeRedirect('https://evil.com%23.phareim.no/'), null)
  assert.equal(safeRedirect('https://evil.com%2f.phareim.no/'), null)
  assert.equal(safeRedirect('https://evil.com:443.phareim.no/'), null)
  // Case, a trailing dot and a scheme inside a scheme.
  assert.equal(safeRedirect('HTTPS://READER.PHAREIM.NO/Feeds'), 'https://reader.phareim.no/Feeds')
  assert.equal(safeRedirect('https://reader.phareim.no./'), null)
  assert.equal(safeRedirect('https:evil.com'), null)
  assert.equal(safeRedirect(' https://evil.com/ '), null)
  assert.equal(safeRedirect('blob:https://reader.phareim.no/x'), null)
  assert.equal(safeRedirect('ftp://reader.phareim.no/'), null)
})

test('relative paths and junk mean no redirect', () => {
  assert.equal(safeRedirect('/feeds'), null)
  assert.equal(safeRedirect('//evil.com/'), null)
  assert.equal(safeRedirect(''), null)
  assert.equal(safeRedirect(undefined), null)
  assert.equal(safeRedirect(['https://phareim.no/']), null)
  assert.equal(safeRedirect('not a url'), null)
})
