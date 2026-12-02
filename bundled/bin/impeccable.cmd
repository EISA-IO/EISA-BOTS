@echo off
rem Impeccable (pbakaus/impeccable): runs the launcher shipped inside the
rem installed skill, which picks the checksum-verified engine binary.
call "%~dp0..\.claude\skills\impeccable\scripts\impeccable.cmd" %*
