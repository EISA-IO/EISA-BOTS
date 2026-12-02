@echo off
rem cbh - Claude-BugHunter CLI (github.com/elementalsouls/Claude-BugHunter).
rem Pure-stdlib Python; bootstrap copies the package from the installed plugin
rem into cbh-pkg\cbh. Uses Hydra's bundled Python when present, else PATH python.
setlocal
set "PYTHONPATH=%~dp0cbh-pkg"
set "PYTHONDONTWRITEBYTECODE=1"
set "PY=%~dp0..\..\runtime\hermes\python\cpython-3.11-windows-x86_64-none\python.exe"
if not exist "%PY%" set "PY=python"
"%PY%" -X utf8 -m cbh.cli %*
