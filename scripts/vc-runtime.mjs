// Windows only: puts the Visual C++ runtime next to every bundled Python, so
// the folder runs on a PC that never installed the VC++ Redistributable.
//
// python-build-standalone ships vcruntime140(_1).dll but not the C++ library
// (msvcp140*.dll) or OpenMP (vcomp140.dll), which torch, numba (ghost-editor)
// and onnxruntime (Headroom) import. Python loads extension modules' DLLs from
// the interpreter's own folder, and a venv runs its base interpreter, so one
// copy per base Python covers every venv on it. App-local deployment is one
// of Microsoft's supported ways to ship the VC++ runtime. The source is this
// machine's System32 (VC++ 2015-2022, present wherever the bootstrap runs).
//
//   node scripts/vc-runtime.mjs [hydra-root]

import { copyFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DLLS = [
  'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'msvcp140_codecvt_ids.dll',
  'vcomp140.dll', 'concrt140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll',
];

/** @param {string} dir */
function list(dir) {
  try {
    return readdirSync(dir).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

/**
 * Every bundled base Python (a folder holding python.exe that is not a venv).
 * @param {string} root  The Hydra folder.
 */
export function bundledPythons(root) {
  const runtime = path.join(root, 'runtime');
  const candidates = [
    ...list(path.join(runtime, 'hermes', 'python')),
    ...list(path.join(runtime, 'hermes-agent-tools')).filter((dir) => /[\\/]python-\d/.test(dir)),
    ...list(path.join(runtime, 'hermes-agent-tools', 'python')),
    ...list(path.join(root, 'data', 'uv', 'python')),
  ];
  return candidates.filter((dir) => existsSync(path.join(dir, 'python.exe')) && !existsSync(path.join(dir, 'pyvenv.cfg')));
}

/**
 * Copies any missing runtime DLL into each bundled Python's folder.
 * @param {string} root
 * @returns {{ copied: number, missing: string[] }}  missing: DLLs this machine does not have either.
 */
export function bundleVcRuntime(root) {
  if (process.platform !== 'win32') return { copied: 0, missing: [] };
  const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const missing = DLLS.filter((dll) => !existsSync(path.join(system32, dll)));
  let copied = 0;
  for (const dir of bundledPythons(root)) {
    for (const dll of DLLS) {
      if (missing.includes(dll)) continue;
      const from = path.join(system32, dll);
      const to = path.join(dir, dll);
      // Refreshed when this PC's copy is newer: a stale msvcp140 next to
      // Python is loaded first and breaks wheels built with a newer MSVC.
      if (existsSync(to) && statSync(to).mtimeMs >= statSync(from).mtimeMs) continue;
      copyFileSync(from, to);
      copied++;
    }
  }
  return { copied, missing };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
  const result = bundleVcRuntime(root);
  console.log(`VC++ runtime: ${result.copied} DLLs copied into ${bundledPythons(root).length} bundled Pythons${result.missing.length ? `; not on this PC: ${result.missing.join(', ')}` : ''}`);
}
