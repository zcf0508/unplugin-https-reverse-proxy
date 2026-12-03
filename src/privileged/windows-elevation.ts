import type { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import process from 'node:process'

/**
 * Windows has no `sudo`: elevation goes through UAC, and the elevated process
 * is a new process that cannot inherit the parent's stdio. The helper talks
 * over a named pipe, so it only needs to be started detached.
 *
 * ShellExecute with the `runas` verb is the documented way to trigger the UAC
 * prompt without a helper binary or a dependency on `sudo-prompt`.
 */
export interface WindowsElevationOptions {
  /** Executable to run elevated; normally the node runtime. */
  file: string
  /** Arguments for that executable. */
  args: string[]
  /** Directory to start in; defaults to the parent's. */
  cwd?: string
}

export type WindowsElevationResult
  = | { ok: true, pid?: number }
    | { ok: false, denied: boolean, message: string }

/** ShellExecute reports a dismissed UAC prompt as `ERROR_CANCELLED`. */
const ERROR_CANCELLED = 1223

/** Quotes an argument for PowerShell's single-quoted string syntax. */
export function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, '\'\'')}'`
}

/**
 * Quotes one argument so the C runtime's command-line parser, which node uses
 * for `process.argv`, reads it back unchanged. ShellExecute takes a single
 * command line, so a path with a space would otherwise split in two.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg === '')
    return '""'
  if (!/[\s"]/.test(arg))
    return arg

  let quoted = '"'
  let backslashes = 0
  for (const char of arg) {
    if (char === '\\') {
      backslashes++
      continue
    }
    // Backslashes are literal unless they precede a quote.
    quoted += char === '"'
      ? `${'\\'.repeat(backslashes * 2 + 1)}"`
      : `${'\\'.repeat(backslashes)}${char}`
    backslashes = 0
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`
}

/**
 * Builds the PowerShell script that starts `file` elevated. Exported so the
 * escaping can be unit-tested without touching a real UAC prompt.
 *
 * `Start-Process` is not used: it joins `-ArgumentList` with spaces without
 * quoting, and it hides the Win32 error code that tells a dismissed prompt
 * apart from a real failure.
 */
export function buildElevationCommand(options: WindowsElevationOptions): string {
  const lines = [
    // The message read back on failure is localized; keep it readable as UTF-8.
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$psi = New-Object System.Diagnostics.ProcessStartInfo',
    `$psi.FileName = ${quotePowerShell(options.file)}`,
    `$psi.Arguments = ${quotePowerShell(options.args.map(quoteWindowsArg).join(' '))}`,
  ]

  if (options.cwd)
    lines.push(`$psi.WorkingDirectory = ${quotePowerShell(options.cwd)}`)

  lines.push(
    '$psi.Verb = \'runas\'',
    '$psi.UseShellExecute = $true',
    '$psi.WindowStyle = \'Hidden\'',
    'try { $p = [System.Diagnostics.Process]::Start($psi); if ($p) { [Console]::Out.Write($p.Id) } }',
    `catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; if ($e.NativeErrorCode -eq ${ERROR_CANCELLED}) { exit ${ERROR_CANCELLED} }; [Console]::Error.Write($e.Message); exit 1 }`,
  )

  return lines.join('\n')
}

/**
 * Starts the helper elevated on Windows. Resolves once UAC has been answered;
 * the helper's own readiness is observed through the named pipe.
 */
export function spawnElevatedOnWindows(options: WindowsElevationOptions): Promise<WindowsElevationResult> {
  return new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', buildElevationCommand(options)],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    )

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString()
    })
    child.stderr.on('data', (data: Buffer) => {
      stderr = (stderr + data.toString()).slice(-4096)
    })

    child.once('error', error => resolve({
      ok: false,
      denied: false,
      message: `could not start PowerShell to request administrator permission: ${error.message}`,
    }))
    child.once('close', (code) => {
      if (code === 0) {
        const pid = Number(stdout.trim())
        return resolve({ ok: true, pid: Number.isSafeInteger(pid) && pid > 0 ? pid : undefined })
      }

      if (code === ERROR_CANCELLED)
        return resolve({ ok: false, denied: true, message: 'administrator permission was cancelled' })

      resolve({
        ok: false,
        denied: false,
        message: `could not start the privileged helper as administrator (PowerShell exited with ${code}).${stderr.trim() ? ` ${stderr.trim()}` : ''}`,
      })
    })
  })
}

export function isWindowsElevationAvailable(): boolean {
  return process.platform === 'win32'
}
