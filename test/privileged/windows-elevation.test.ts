import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { buildElevationCommand, quotePowerShell, quoteWindowsArg } from '../../src/privileged/windows-elevation'

describe('windows elevation command', () => {
  it('starts the executable with the runas verb', () => {
    const command = buildElevationCommand({
      file: 'C:\\Program Files\\nodejs\\node.exe',
      args: ['C:\\app\\privileged-helper.js', '--socket', '\\\\.\\pipe\\uhrp-1', '--token', 'abc'],
    })

    expect(command).toContain(`$psi.Verb = 'runas'`)
    expect(command).toContain(`$psi.FileName = 'C:\\Program Files\\nodejs\\node.exe'`)
    expect(command).toContain(`$psi.Arguments = 'C:\\app\\privileged-helper.js --socket \\\\.\\pipe\\uhrp-1 --token abc'`)
  })

  it('passes the working directory when provided', () => {
    const command = buildElevationCommand({ file: 'helper.exe', args: [], cwd: 'C:\\work dir' })

    expect(command).toContain(`$psi.WorkingDirectory = 'C:\\work dir'`)
  })

  it('doubles single quotes so PowerShell treats them literally', () => {
    expect(quotePowerShell(`C:\\it's here`)).toBe(`'C:\\it''s here'`)
  })

  it('keeps a path with an apostrophe intact through escaping', () => {
    const command = buildElevationCommand({ file: `C:\\o'brien\\node.exe`, args: [] })

    expect(command).toContain(`'C:\\o''brien\\node.exe'`)
    // An unescaped quote would terminate the literal and break the command.
    expect(command).not.toContain(`'C:\\o'brien\\node.exe'`)
  })

  // A user name with a space puts one in %TEMP%, and so in every helper path.
  it.skipIf(process.platform !== 'win32')('hands every argument to node unchanged', () => {
    const args = [
      'C:\\Users\\John Doe\\AppData\\Local\\Temp\\caddy.exe',
      'C:\\dir with space\\',
      'say "hi"',
      'back\\\\"slash',
      '',
      'plain',
    ]
    const commandLine = [
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      ...args,
    ].map(quoteWindowsArg).join(' ')

    const result = spawnSync(process.execPath, [commandLine], { windowsVerbatimArguments: true, encoding: 'utf8' })

    expect(JSON.parse(result.stdout)).toEqual(args)
  })
})
