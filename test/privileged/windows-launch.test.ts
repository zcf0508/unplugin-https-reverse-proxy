import type { WindowsElevationOptions, WindowsElevationResult } from '../../src/privileged/windows-elevation'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PrivilegeDeniedError, startPrivilegedHelper } from '../../src/privileged/launch'

// Stands in for the UAC prompt: runs the real helper as the current user, or
// answers the prompt the way the test sets.
const uac = vi.hoisted(() => ({ answer: undefined as WindowsElevationResult | undefined }))

vi.mock('../../src/privileged/windows-elevation', () => ({
  spawnElevatedOnWindows: async ({ file, args, cwd }: WindowsElevationOptions): Promise<WindowsElevationResult> => {
    if (uac.answer)
      return uac.answer
    const child = spawn(file, args, { cwd, stdio: 'ignore', windowsHide: true })
    return { ok: true, pid: child.pid }
  },
}))

const root = join(__dirname, '../..')

describe.skipIf(process.platform !== 'win32')('privileged helper on Windows', () => {
  it('reports why the helper refused to start instead of waiting for the pipe', async () => {
    uac.answer = undefined
    const startedAt = Date.now()

    await expect(startPrivilegedHelper({
      socketPath: `\\\\.\\pipe\\uhrp-test-${process.pid}`,
      token: 'unused',
      helperEntry: process.execPath,
      helperArgs: [join(root, 'node_modules/tsx/dist/cli.mjs'), join(root, 'src/privileged-helper.ts')],
      caddyBin: join(root, 'test/.uhrp/missing-caddy.exe'),
      caddyConfigPath: root,
      connectTimeoutMs: 60_000,
    })).rejects.toThrow(/exited before accepting connections\..*Caddy binary is not readable/)

    expect(Date.now() - startedAt).toBeLessThan(30_000)
  }, 40_000)

  it('treats a dismissed UAC prompt as a choice, not a crash', async () => {
    uac.answer = { ok: false, denied: true, message: 'administrator permission was cancelled' }

    await expect(startPrivilegedHelper({
      socketPath: `\\\\.\\pipe\\uhrp-test-${process.pid}`,
      token: 'unused',
      helperEntry: process.execPath,
      caddyBin: 'caddy.exe',
      caddyConfigPath: 'CADDYFILE',
    })).rejects.toBeInstanceOf(PrivilegeDeniedError)
  })
})
