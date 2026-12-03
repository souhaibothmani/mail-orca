// Images of a mail fetched by the worker (src/images.ts), run by `orca plugin test .`.
import { afterEach, assert, test } from 'orca/testing'
import * as I from './images'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
afterEach(() => I.useTransport(null))

/** A fake server: answers by URL, records what it was asked. */
function serve(routes: Record<string, { status: number; body?: Uint8Array; location?: string } | Error>) {
  const asked: string[] = []
  I.useTransport(async (url) => {
    asked.push(url.href)
    const r = routes[url.href] ?? { status: 404 }
    if (r instanceof Error) throw r
    return {
      status: r.status,
      location: r.location ?? null,
      length: r.body?.length ?? 0,
      drop: () => undefined,
      read: async (cap) => (!r.body ? null : r.body.length <= cap ? r.body : 'big')
    }
  })
  return asked
}

test('the local network is never fetched: names, trailing dots, literal and mapped addresses', () => {
  for (const h of ['localhost', 'localhost.', 'printer', 'router.', 'nas.local', 'nas.local.', 'x.internal.', 'box.lan', '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.100.1.1', '[::1]', 'fd00::1', 'fe80::1', '0.0.0.0', '0x7f000001', '[::ffff:127.0.0.1]', '[::7f00:1]', '[64:ff9b::a00:1]'])
    assert.equal(I.isPrivateHost(h), true, h)
  for (const h of ['www.boardofinnovation.com', 'images.example.org', 'cdn.test.', '8.8.8.8', '172.32.0.1', '[2001:4860::8888]']) assert.equal(I.isPrivateHost(h), false, h)
  for (const a of ['127.0.0.1', '::1', '::ffff:10.0.0.1', '::ffff:a00:1', '64:ff9b::c0a8:101', 'fe80::1%en0']) assert.equal(I.isPrivateAddress(a), true, a)
  assert.equal(I.isPrivateAddress('142.250.180.14'), false)
})

test('the address check at connection time: a public name that resolves to a private address is refused', async () => {
  const run = (answers: { address: string; family: number }[], all: boolean) =>
    new Promise<{ err: Error | null; address: unknown }>((resolve) =>
      I.guardedLookup(async () => answers)('x.nip.io', { all }, (err, address) => resolve({ err, address }))
    )
  const bad = await run([{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }], true)
  assert.match(bad.err?.message ?? '', /private network/)
  assert.equal((bad.err as { code?: string } | null)?.code, 'PRIVATE')
  const good = await run([{ address: '93.184.216.34', family: 4 }], false)
  assert.equal(good.err, null)
  assert.equal(good.address, '93.184.216.34')
  const list = await run([{ address: '93.184.216.34', family: 4 }], true)
  assert.deepEqual(list.address, [{ address: '93.184.216.34', family: 4 }])
})

test('only real images become data: URLs, by their bytes', () => {
  assert.match(I.toDataUrl(PNG) ?? '', /^data:image\/png;base64,/)
  assert.equal(I.toDataUrl(new TextEncoder().encode('<svg onload="x()"></svg>')), null, 'no SVG')
  assert.equal(I.toDataUrl(new TextEncoder().encode('<html><script>x</script>')), null, 'no HTML')
  assert.equal(I.toDataUrl(new Uint8Array(I.MAX_IMAGE_BYTES + 1).fill(0x89)), null, 'not too big')
  assert.equal(I.sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(I.sniff(new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66])), 'image/avif')
  // A newsletter banner over one answer's size is still an image (sent in pieces).
  const big = new Uint8Array(2_000_000)
  big.set(PNG)
  assert.match(I.toDataUrl(big) ?? '', /^data:image\/png;base64,/)
})

test('downloads: images, redirects checked again, never vs not now', async () => {
  const asked = serve({
    'https://cdn.test/logo.png': { status: 200, body: PNG },
    'https://cdn.test/hop': { status: 301, location: '/logo.png' },
    'https://cdn.test/moved': { status: 302, location: 'http://localhost./admin' },
    'https://cdn.test/huge': { status: 200, body: new Uint8Array(I.MAX_IMAGE_BYTES + 10).fill(0x89) },
    'https://cdn.test/page': { status: 200, body: new TextEncoder().encode('<html></html>') },
    'https://cdn.test/busy': { status: 503 },
    'https://cdn.test/down': new Error('ECONNRESET'),
    'https://cdn.test/cut': { status: 200 },
    'https://rebind.test/x.png': Object.assign(new Error('rebind.test is on a private network'), { code: 'PRIVATE' })
  })
  assert.match((await I.fetchImage('https://cdn.test/logo.png')).data ?? '', /^data:image\/png;base64,/)
  assert.match((await I.fetchImage('https://cdn.test/hop')).data ?? '', /^data:image\/png;base64,/, 'a redirect is followed')
  assert.deepEqual(await I.fetchImage('https://cdn.test/moved'), { data: null, final: true })
  assert.ok(!asked.some((u) => u.includes('localhost')), 'the local address is never asked')
  assert.deepEqual(await I.fetchImage('https://cdn.test/huge'), { data: null, final: true })
  assert.deepEqual(await I.fetchImage('https://cdn.test/page'), { data: null, final: true }, 'a page is not an image')
  assert.deepEqual(await I.fetchImage('https://cdn.test/busy'), { data: null, final: false }, 'a server error is "not now"')
  assert.deepEqual(await I.fetchImage('https://cdn.test/down'), { data: null, final: false }, 'a network error is "not now"')
  assert.deepEqual(await I.fetchImage('https://cdn.test/cut'), { data: null, final: false }, 'a body cut or timed out is "not now"')
  assert.deepEqual(await I.fetchImage('https://rebind.test/x.png'), { data: null, final: true }, 'a private address at connect is "never"')
  for (const u of ['http://localhost.:8080/x.png', 'https://user:pw@cdn.test/logo.png', 'ftp://cdn.test/logo.png', 'not a url'])
    assert.deepEqual(await I.fetchImage(u), { data: null, final: true }, u)
})
