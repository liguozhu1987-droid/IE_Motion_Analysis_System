import { spawnSync, SpawnSyncReturns } from 'node:child_process';

export interface FfmpegProbeResult {
  ok: boolean;
  detail: string;
}

export function formatFfmpegExit(status: number | null, signal: NodeJS.Signals | null): string {
  if (status === null) return `terminated by ${signal ?? 'unknown signal'}`;
  const unsigned = status >>> 0;
  const ntStatus = process.platform === 'win32' && unsigned >= 0xc0000000
    ? ` (0x${unsigned.toString(16).padStart(8, '0')})`
    : '';
  return `exit code ${status}${ntStatus}`;
}

function failureDetail(result: SpawnSyncReturns<string>): string {
  if (result.error) return result.error.message;
  const exit = formatFfmpegExit(result.status, result.signal);
  const stderr = result.stderr?.trim();
  return stderr ? `${exit}: ${stderr.slice(-300)}` : exit;
}

export function probeFfmpeg(executable: string): FfmpegProbeResult {
  const version = spawnSync(executable, ['-hide_banner', '-version'], {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
  });
  if (version.error || version.status !== 0) {
    return { ok: false, detail: `version probe failed: ${failureDetail(version)}` };
  }

  const nullOutput = process.platform === 'win32' ? 'NUL' : '-';
  const encode = spawnSync(executable, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=0.1',
    '-frames:v', '1', '-threads', '1', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-f', 'null', nullOutput,
  ], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  if (encode.error || encode.status !== 0) {
    return { ok: false, detail: `libx264 smoke encode failed: ${failureDetail(encode)}` };
  }

  const versionLine = String(version.stdout ?? version.stderr ?? '').split(/\r?\n/, 1)[0].trim();
  return { ok: true, detail: `${versionLine}; libx264 smoke encode passed` };
}
