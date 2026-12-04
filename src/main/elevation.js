// Eisa Bots runs as administrator on Windows, and keeps Hermes working anyway.
//
// The packaged app relaunches itself through UAC when started without admin
// rights. Hermes Agent refuses to start its gateway from an elevated process
// ("client_elevated": a gateway started as admin would lock every normal
// Hermes window out of it), but an elevated Hermes window works fine with a
// gateway that is already running non-elevated. So before a Hermes chat or
// bot opens, an elevated Eisa Bots makes sure such a gateway runs: it leaves
// a request file and starts its own exe through explorer.exe, which runs it
// with the desktop's normal token. That copy sees the request, starts the
// gateway hidden and exits without opening a window.

import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR, HERMES_HOME, IS_WIN } from './paths.js';
import { log, describe } from './crashlog.js';
import { psQuote } from './relocate.js';

const SYSTEM32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
/** Added to the elevated relaunch so a failed elevation check can never loop. */
export const ELEVATED_FLAG = '--eisa-elevated';
const GATEWAY_REQUEST = path.join(DATA_DIR, 'eisa-hermes-gateway.request');
const HIGH_INTEGRITY = 'S-1-16-12288';

/** True when this process has a full administrator token (high integrity). */
export function isElevated() {
  if (!IS_WIN) return false;
  try {
    const groups = execFileSync(path.join(SYSTEM32, 'whoami.exe'), ['/groups'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    return groups.includes(HIGH_INTEGRITY);
  } catch {
    return false;
  }
}

/**
 * Starts this exe again as administrator (UAC prompt). False when the user
 * declined or Windows refused.
 * @param {string[]} args  Command-line arguments to pass on.
 */
export function relaunchElevated(args) {
  const quote = psQuote;
  const list = [...args, ELEVATED_FLAG].map((a) => quote(/\s/.test(a) ? `"${a}"` : a)).join(',');
  const command = `Start-Process -FilePath ${quote(process.execPath)} -ArgumentList ${list} -WorkingDirectory ${quote(process.cwd())} -Verb RunAs`;
  try {
    execFileSync(path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch (error) {
    log(`elevation: relaunch as administrator failed or was declined: ${describe(error)}`);
    return false;
  }
}

/** A Hermes gateway is up (whoever started it). */
export function gatewayRunning() {
  try {
    const state = JSON.parse(readFileSync(path.join(HERMES_HOME, 'gateway_state.json'), 'utf8'));
    if (state.gateway_state !== 'running' || !Number.isInteger(state.pid)) return false;
    // A state file copied from another folder or PC names a pid there; on
    // this machine that pid may be any unrelated process.
    if (typeof state.hermes_home !== 'string' || path.resolve(state.hermes_home).toLowerCase() !== path.resolve(HERMES_HOME).toLowerCase()) return false;
    process.kill(state.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stops the running gateway. It loads its plugins once, at its start, so after
 * they change it must go: the next Hermes window starts a fresh one, and the
 * windows still open reconnect to that.
 */
export function stopGateway() {
  if (!gatewayRunning()) return;
  try {
    const { pid } = JSON.parse(readFileSync(path.join(HERMES_HOME, 'gateway_state.json'), 'utf8'));
    if (IS_WIN) execFileSync(path.join(SYSTEM32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 });
    else process.kill(pid);
    log(`hermes gateway: stopped (pid ${pid}) so the next one loads the changed plugins`);
  } catch (error) {
    log(`hermes gateway: could not stop it after a plugin change: ${describe(error)}`);
  }
}

/**
 * Elevated app only: makes sure a non-elevated Hermes gateway runs before a
 * Hermes chat or bot pane opens. Resolves false when none came up in time;
 * the pane then shows Hermes' own reconnect message.
 */
export function ensureUserGateway() {
  // Two Hermes panes opening together share one request: a second helper
  // would find the request already taken and fall into the UAC relaunch.
  pendingGateway ??= startUserGateway().finally(() => { pendingGateway = undefined; });
  return pendingGateway;
}

/** @type {Promise<boolean> | undefined} */
let pendingGateway;

async function startUserGateway() {
  if (gatewayRunning()) return true;
  try {
    writeFileSync(GATEWAY_REQUEST, String(Date.now()));
    spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [process.execPath], { detached: true, stdio: 'ignore' }).unref();
  } catch (error) {
    log(`hermes gateway: could not ask for a non-elevated start: ${describe(error)}`);
    return false;
  }
  for (let i = 0; i < 60; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (gatewayRunning()) return true;
  }
  log('hermes gateway: no non-elevated gateway came up within 30 s');
  return false;
}

/** In a freshly started copy: was it started to launch the gateway? Consumes the request. */
export function takeGatewayRequest() {
  if (!IS_WIN) return false;
  try {
    const at = Number(readFileSync(GATEWAY_REQUEST, 'utf8'));
    // Only the non-elevated copy explorer.exe starts may act on it; an
    // elevated start (the UAC relaunch) would run the gateway as admin.
    if (isElevated()) return false;
    rmSync(GATEWAY_REQUEST, { force: true });
    return Date.now() - at < 60_000;
  } catch {
    return false;
  }
}

/**
 * Starts the Hermes gateway hidden and detached, with the same environment
 * Hermes terminals get (OpenRouter key included). --idle-exit: it ends once no
 * Hermes window uses it, so a changed key or model applies on the next start.
 */
export async function startGatewayDetached() {
  const { hermesLaunch } = await import('./hermes.js');
  const { baseEnvironment } = await import('./agents.js');
  const spec = await hermesLaunch(['gateway', 'run', '--accept-hooks', '--idle-exit'], baseEnvironment());
  spawn(spec.file, spec.args, { cwd: HERMES_HOME, env: spec.env, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  log(`hermes gateway: started non-elevated for the elevated window (pid ${process.pid} helper)`);
}
