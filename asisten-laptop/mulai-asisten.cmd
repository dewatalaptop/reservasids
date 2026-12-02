@echo off
title Asisten Catatan Reservasi (Claude)
cd /d "%~dp0.."
node asisten-laptop\asisten.cjs %*
echo.
echo Asisten berhenti. Tekan tombol apa saja untuk menutup.
pause >nul
