import { vi } from 'vitest'
import { EventEmitter } from 'events'
import fs from 'fs'
import net from 'net'
import os from 'os'
import { join } from 'path'
import { getState, isListening } from '../src/hosts-config.js'
import Server from '../src/server.js'

describe('hosts config', () => {
  let dir

  beforeEach(() => {
    dir = fs.mkdtempSync(join(os.tmpdir(), 'front-proxy-'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('getState shows every configured host as pending before the proxy starts', () => {
    const server = new Server()

    server.proxyHostsPath = join(dir, 'proxyHosts.json')
    server.keysPath = dir
    server.saveProxyHosts({ 'my.local': { port: 3000 } })

    expect(getState(server)).toMatchObject({
      https: false,
      active: {},
      config: { 'my.local': { port: 3000, certStatus: 'default' } },
      pending: true,
    })
  })

  it('isListening gives up on a port that does not answer', async () => {
    const socket = Object.assign(new EventEmitter(), {
      destroy: vi.fn(),
      setTimeout: (_ms: number, onTimeout: () => void) => setImmediate(onTimeout),
    })

    vi.spyOn(net, 'connect').mockReturnValue(socket as unknown as net.Socket)

    expect(await isListening(3000)).toBe(false)
    expect(socket.destroy).toHaveBeenCalled()
  })
})
