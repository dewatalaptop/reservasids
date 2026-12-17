@echo off
rem Perbarui salinan Claude khusus asisten (%USERPROFILE%\.claude-asisten\claude.exe) dari instalasi Claude Code npm,
rem HANYA bila versi baru itu benar-benar bisa dijalankan. Asisten tetap memakai salinan lama sampai ini dijalankan.
setlocal
set "BARU=%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe"
set "TETAP=%USERPROFILE%\.claude-asisten\claude.exe"
"%BARU%" --version >nul 2>&1
if errorlevel 1 (
  echo Claude Code versi baru belum terpasang dengan benar. Salinan asisten TIDAK diganti.
  goto :akhir
)
for %%A in ("%BARU%") do if %%~zA LSS 50000000 (
  echo File Claude Code terlalu kecil, kemungkinan unduhan belum lengkap. Salinan asisten TIDAK diganti.
  goto :akhir
)
if not exist "%USERPROFILE%\.claude-asisten" mkdir "%USERPROFILE%\.claude-asisten"
copy /y "%BARU%" "%TETAP%.baru" >nul && "%TETAP%.baru" --version && (
  move /y "%TETAP%" "%TETAP%.lama" >nul 2>&1
  move /y "%TETAP%.baru" "%TETAP%" >nul
  echo Salinan asisten diperbarui. Nyalakan ulang asisten supaya memakai versi baru.
)
:akhir
endlocal
