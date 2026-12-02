@echo off
rem Captions (Whisper) for the AI Video Editor skill: see whisper-transcribe-pkg\transcribe.py.
rem Python is only the glue around the compiled whisper.cpp binary; it uses
rem Hydra's bundled Python when present, else whatever python is on PATH.
setlocal
set "PYTHONPATH=%~dp0..\.local\lib\faster-whisper;%PYTHONPATH%"
set "PY=%~dp0..\..\runtime\hermes\python\cpython-3.11-windows-x86_64-none\python.exe"
if not exist "%PY%" set "PY=python"
"%PY%" "%~dp0whisper-transcribe-pkg\transcribe.py" %*
