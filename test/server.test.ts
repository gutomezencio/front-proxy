import { vi } from 'vitest'
import type { AddressInfo } from 'net'
import fs from 'fs'
import http from 'http'
import net from 'net'
import os from 'os'
import { join } from 'path'
import Hapi from '@hapi/hapi'
import Server from '../src/server.js'
import { writeCert } from './helpers/certs.js'

// Points a Server at temp files so tests never touch /etc/hosts or the real config.
const createServer = (dir, proxyHosts = {}) => {
  const server = new Server()

  server.hostFilePath = join(dir, 'hosts')
  server.proxyHostsPath = join(dir, 'proxyHosts.json')
  server.keysPath = dir
  fs.writeFileSync(server.hostFilePath, '127.0.0.1 localhost\n')
  server.saveProxyHosts(proxyHosts)

  return server
}

const readConfig = (server) => JSON.parse(fs.readFileSync(server.proxyHostsPath, 'utf8'))

describe('Server', () => {
  let dir

  beforeEach(() => {
    dir = fs.mkdtempSync(join(os.tmpdir(), 'front-proxy-'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('keeps the config and keys in FRONT_PROXY_HOME', () => {
    process.env.FRONT_PROXY_HOME = dir

    try {
      const server = new Server()

      expect(server.proxyHostsPath).toBe(join(dir, 'proxyHosts.json'))
      expect(server.keysPath).toBe(join(dir, 'keys'))
    } finally {
      delete process.env.FRONT_PROXY_HOME
    }
  })

  it('loads hosts from the config and ignores the $comment key', () => {
    const server = createServer(dir, { 'my.local': { port: 3000 } })

    expect(readConfig(server).$comment).toBeDefined()
    expect(server.loadProxyHosts()).toEqual({ 'my.local': { port: 3000 } })
  })

  it('skips config entries that could inject into the hosts file or escape the keys folder', () => {
    const server = createServer(dir)

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    fs.writeFileSync(
      server.proxyHostsPath,
      JSON.stringify({
        'my.local': { port: 3000 },
        'evil.local\n1.2.3.4 bank.com': { port: 3000 },
        'loop.local': { port: 443 },
        'path.local': { port: 3000, cert: '../../etc/x' },
      }),
    )

    expect(server.loadProxyHosts()).toEqual({ 'my.local': { port: 3000 } })
    expect(console.warn).toHaveBeenCalledTimes(3)
  })

  it('skips invalid entries without a warning when loading quietly', () => {
    const server = createServer(dir)

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    fs.writeFileSync(server.proxyHostsPath, JSON.stringify({ 'my.local': { port: 3000 }, 'bad.local': null }))

    expect(server.loadProxyHosts({ quiet: true })).toEqual({ 'my.local': { port: 3000 } })
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('a new host uses the cert named after it when that cert exists', () => {
    const server = createServer(dir)

    expect(server.hostEntry('my.local', 3000)).toEqual({ port: 3000 })

    writeCert(dir, 'my.local')

    expect(server.hostEntry('my.local', 3000)).toEqual({ port: 3000, cert: 'my.local' })
  })

  it('add saves the host to the config without touching the hosts file', () => {
    const server = createServer(dir)

    server.add({ host: 'my.local', port: 3000 })

    expect(fs.readFileSync(server.hostFilePath, 'utf8')).toBe('127.0.0.1 localhost\n')
    expect(readConfig(server)['my.local']).toEqual({ port: 3000 })
  })

  it('remove deletes the host from the config without touching the hosts file', () => {
    const server = createServer(dir)

    server.add({ host: 'my.local', port: 3000 })
    server.remove('my.local')

    expect(fs.readFileSync(server.hostFilePath, 'utf8')).toBe('127.0.0.1 localhost\n')
    expect(readConfig(server)['my.local']).toBeUndefined()
  })

  describe('hosts file', () => {
    const block = [
      '# <FRONT-PROXY-HOSTS>',
      '# > my.local < Host added by front-proxy',
      '127.0.0.1 my.local',
      '# > api.local < Host added by front-proxy',
      '127.0.0.1 api.local',
      '# </FRONT-PROXY-HOSTS>',
    ].join('\n')

    const readHosts = (server) => fs.readFileSync(server.hostFilePath, 'utf8')

    it('writeHostsFile writes one block with every configured host', () => {
      const server = createServer(dir, { 'my.local': { port: 3000 }, 'api.local': { port: 4000 } })

      server.writeHostsFile()
      server.writeHostsFile()

      expect(readHosts(server)).toBe(`127.0.0.1 localhost\n\n${block}\n`)
    })

    it('writeHostsFile starts the block on a new line when the file does not end with one', () => {
      const server = createServer(dir, { 'my.local': { port: 3000 }, 'api.local': { port: 4000 } })

      fs.writeFileSync(server.hostFilePath, '127.0.0.1 localhost')
      server.writeHostsFile()

      expect(readHosts(server)).toBe(`127.0.0.1 localhost\n\n${block}\n`)
    })

    it('cleanHostsFile removes the block and legacy entries, keeping the user lines', () => {
      const server = createServer(dir)
      const original = '127.0.0.1 localhost\n127.0.0.1 other.local\n'

      fs.writeFileSync(
        server.hostFilePath,
        [
          '127.0.0.1 localhost',
          '',
          '# > old.local < Host added by front-proxy',
          '127.0.0.1 old.local',
          '127.0.0.1 other.local',
          '',
          block.replace(/\n/g, '\r\n'),
          '',
        ].join('\n'),
      )

      server.cleanHostsFile()

      expect(readHosts(server)).toBe(original)
    })

    it('cleanHostsFile only drops the entries after a start line without an end line', () => {
      const server = createServer(dir)

      fs.writeFileSync(
        server.hostFilePath,
        '127.0.0.1 localhost\n# <FRONT-PROXY-HOSTS>\n# > my.local < Host added by front-proxy\n127.0.0.1 my.local\n127.0.0.1 other.local\n',
      )

      server.cleanHostsFile()

      expect(readHosts(server)).toBe('127.0.0.1 localhost\n127.0.0.1 other.local\n')
    })

    it('writeHostsFile writes nothing without hosts, and cleanHostsFile keeps the final newline', () => {
      const server = createServer(dir)

      server.writeHostsFile()

      expect(readHosts(server)).toBe('127.0.0.1 localhost\n')

      fs.writeFileSync(server.hostFilePath, '# <FRONT-PROXY-HOSTS>\n# </FRONT-PROXY-HOSTS>\n')
      server.cleanHostsFile()

      expect(readHosts(server)).toBe('\n')
    })

    it('stop runs once', async () => {
      const server = createServer(dir)

      vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
      await Promise.all([server.stop(), server.stop()])

      expect(process.exit).toHaveBeenCalledTimes(1)
    })

    it('stop removes the hosts, unless they are persisted', async () => {
      const server = createServer(dir, { 'my.local': { port: 3000 }, 'api.local': { port: 4000 } })

      vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)

      server.writeHostsFile()
      server.persistHosts = true
      await server.stop()

      expect(readHosts(server)).toContain(block)

      server.stopping = false
      server.persistHosts = false
      await server.stop()

      expect(readHosts(server)).toBe('127.0.0.1 localhost\n')
      expect(process.exit).toHaveBeenCalledTimes(2)
    })
  })

  it('add, remove and list explain what went wrong', () => {
    const server = createServer(dir, { 'my.local': { port: 3000 } })

    vi.spyOn(console, 'error').mockImplementation(() => {})

    server.add({ host: 'my.local', port: 4000 })
    server.remove('other.local')

    expect(vi.mocked(console.error).mock.calls[0][0]).toContain('my.local is already added')
    expect(vi.mocked(console.error).mock.calls[1][0]).toContain('Host not found')
    expect(readConfig(server)['my.local']).toEqual({ port: 3000 })

    createServer(dir).list()

    expect(vi.mocked(console.log).mock.calls.at(-1)![0]).toContain('No hosts configured')

    // The same limit as the admin page and the MCP server.
    const full = createServer(
      dir,
      Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`h${i}.local`, { port: 3000 + i }])),
    )

    full.add({ host: 'one-more.local', port: 5000 })

    expect(vi.mocked(console.error).mock.calls[2][0]).toContain('front-proxy supports up to 100 hosts')
  })

  it('list prints every configured host', () => {
    const server = createServer(dir, { 'my.local': { port: 3000, cert: 'my.local' } })

    server.list()

    expect(console.log).toHaveBeenCalledWith('ℹ Hosts\n\n  my.local  →  :3000   cert: my.local\n')
  })

  describe('proxy route', () => {
    let target
    let hapiServer

    beforeEach(async () => {
      target = http.createServer((req, res) => res.end(`hello from ${req.url}`))
      await new Promise<void>((done) => target.listen(0, '127.0.0.1', done))
    })

    afterEach(async () => {
      await hapiServer.stop()
      await new Promise<void>((done) => target.close(() => done()))
    })

    it('proxies a known host to its local port and returns 502 for unknown hosts', async () => {
      const server = createServer(dir, { 'my.local': { port: (target.address() as AddressInfo).port } })

      hapiServer = Hapi.server({ port: 0 })
      await server.startServer(hapiServer)

      const proxied = await hapiServer.inject({ url: '/page', headers: { host: 'my.local' } })
      const unknown = await hapiServer.inject({ url: '/', headers: { host: 'other.local' } })

      expect(proxied.statusCode).toBe(200)
      expect(proxied.payload).toBe('hello from /page')
      expect(unknown.statusCode).toBe(502)

      const prototypeKey = await hapiServer.inject({ url: '/', headers: { host: 'constructor' } })

      expect(prototypeKey.statusCode).toBe(502)
    })

    it('returns 502 for a request without a Host header, or before any host is active', async () => {
      const server = createServer(dir, { 'my.local': { port: (target.address() as AddressInfo).port } })

      hapiServer = Hapi.server({ port: 0, host: '127.0.0.1' })
      await server.startServer(hapiServer)
      await hapiServer.start()

      const raw = await new Promise<string>((done, reject) => {
        let text = ''
        const socket = net.connect(hapiServer.info.port, '127.0.0.1', () => socket.write('GET / HTTP/1.0\r\n\r\n'))
        socket.on('data', (chunk) => (text += chunk))
        socket.on('end', () => done(text))
        socket.on('error', reject)
      })

      expect(raw).toMatch(/^HTTP\/1\.\d 502/)
      expect(raw).toContain('no proxy rule for host ""')

      server.activeHosts = undefined

      const inactive = await hapiServer.inject({ url: '/', headers: { host: 'my.local' } })

      expect(inactive.statusCode).toBe(502)
    })
  })
})
