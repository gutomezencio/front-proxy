import { vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import { join } from 'path'

// The entry scripts run on import, so each test sets process.argv first and imports a fresh
// copy. child_process is mocked: nothing is spawned and mkcert never runs.

const { child, spawn } = vi.hoisted(() => {
  const fakeChild = {
    on: vi.fn<(event: string, listener: (code: number | null) => void) => void>(),
    kill: vi.fn(),
  }

  return {
    child: fakeChild,
    spawn: vi.fn<(command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => typeof fakeChild>(
      () => fakeChild,
    ),
  }
})

vi.mock('child_process', () => ({
  spawn,
  execFile: vi.fn(),
  execFileSync: vi.fn(),
}))

describe('entry points', () => {
  const argv = process.argv
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
  let dir
  let listeners

  beforeEach(() => {
    dir = fs.mkdtempSync(join(os.tmpdir(), 'front-proxy-'))
    process.env.FRONT_PROXY_HOME = join(dir, 'config')
    listeners = Object.fromEntries(signals.map((signal) => [signal, process.listeners(signal)]))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    spawn.mockClear()
    child.on.mockClear()
    child.kill.mockClear()
    vi.resetModules()
  })

  afterEach(() => {
    signals.forEach((signal) => {
      process
        .listeners(signal)
        .filter((listener) => !listeners[signal].includes(listener))
        .forEach((listener) => process.removeListener(signal, listener))
    })
    process.argv = argv
    process.exitCode = undefined
    delete process.env.FRONT_PROXY_HOME
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('the bin runs start.js, which spawns the proxy under sudo for start', async () => {
    process.argv = ['node', 'front-proxy', '--persist-hosts']

    await import('../src/bin-running.js')

    const [executable, args, options] = spawn.mock.calls[0]

    expect(executable).toBe('sudo')
    expect(args).toContain(`FRONT_PROXY_HOME=${process.env.FRONT_PROXY_HOME}`)
    expect(args.at(-1)).toBe('--persist-hosts')
    expect(options.env.FRONT_PROXY_HOME).toBe(process.env.FRONT_PROXY_HOME)
    expect(vi.mocked(console.log).mock.calls[0][0]).toContain('front-proxy needs your password')
    expect(fs.existsSync(join(process.env.FRONT_PROXY_HOME!, 'proxyHosts.json'))).toBe(true)

    // Ctrl+C also reaches the sudo child, which cleans up; the wrapper only waits for it.
    process.emit('SIGINT')
    expect(child.kill).not.toHaveBeenCalled()

    // The wrapper exits with the child's exit code.
    const [, onExit] = child.on.mock.calls.find(([event]) => event === 'exit')!

    onExit(3)
    expect(process.exitCode).toBe(3)
  })

  it('start.js runs the other commands as the current user', async () => {
    process.argv = ['node', 'front-proxy', 'list']

    await import('../src/start.js')

    const [executable, args] = spawn.mock.calls[0]

    expect(executable).toBe(process.execPath)
    expect(args.slice(1)).toEqual(['list'])
    expect(console.log).not.toHaveBeenCalled()
  })

  it('start.js passes signals on to a child that runs as the user, like the MCP server', async () => {
    process.argv = ['node', 'front-proxy', 'mcp']

    await import('../src/start.js')

    const [executable, args] = spawn.mock.calls[0]

    expect(executable).toBe(process.execPath)
    expect(args.slice(1)).toEqual(['mcp'])

    process.emit('SIGTERM')
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')

    // A child killed by a signal has no exit code.
    const [, onExit] = child.on.mock.calls.find(([event]) => event === 'exit')!

    onExit(null)
    expect(process.exitCode).toBeUndefined()
  })

  it('proxy-server.js runs the command', async () => {
    process.argv = ['node', 'proxy-server.js', 'add', 'my.local:3000']

    await import('../src/proxy-server.js')

    const config = JSON.parse(fs.readFileSync(join(process.env.FRONT_PROXY_HOME!, 'proxyHosts.json'), 'utf8'))

    expect(config['my.local']).toEqual({ port: 3000 })
  })

  it('proxy-server.js reports invalid input', async () => {
    process.argv = ['node', 'proxy-server.js', 'add', 'my.local:443']

    await import('../src/proxy-server.js')

    expect(process.exitCode).toBe(1)
    expect(vi.mocked(console.error).mock.calls[0][0]).toContain('Port 443 is used by front-proxy itself')
  })
})
