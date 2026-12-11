@echo off
REM ============================================================================
REM Carpet Orders — первичная установка на сервере.
REM Запускается ОДИН РАЗ после `git clone`. Дальше — update.bat / start.bat.
REM
REM Что делает:
REM   1. Проверяет наличие java/mvn/node/psql (путь к mvn запоминает в deploy\local-tools.bat)
REM   2. Создаёт БД carpet_db (postgres/postgres)
REM   3. Билдит фронт + бэк (jar с фронтом внутри)
REM   4. Регистрирует задачу авто-обновления в Task Scheduler
REM   5. Запускает приложение
REM
REM Запуск: правой кнопкой → «Запуск от имени администратора».
REM ============================================================================

setlocal enabledelayedexpansion
cd /d "%~dp0\.."
set ROOT=%CD%
set PGPASSWORD=postgres
title Carpet Orders - Setup

REM Ранняя очистка: останавливаем свой java.exe (держит файлы), чистим dist/target.
REM Без этого vite падает EPERM при попытке очистить frontend\dist\assets.
REM Только свой процесс: `taskkill /IM java.exe` клал и «Верфь» на том же сервере.
call "%ROOT%\deploy\stop.bat" >nul 2>&1
timeout /t 3 /nobreak >nul

REM Несколько попыток rmdir с задержкой — Windows Defender может держать файл
REM пару секунд после освобождения процессом.
call :force_rmdir "%ROOT%\frontend\dist"
call :force_rmdir "%ROOT%\backend\target"
goto :after_clean

:force_rmdir
set "DIR=%~1"
if not exist "%DIR%" exit /b 0
for /L %%i in (1,1,5) do (
    rmdir /S /Q "%DIR%" 2>nul
    if not exist "%DIR%" exit /b 0
    timeout /t 2 /nobreak >nul
)
echo.
echo ОШИБКА: не удалось удалить папку %DIR%
echo Закройте Проводник/IDE открытые на этой папке, или добавьте папку C:\carpets
echo в исключения антивируса (Windows Defender / Касперский / прочее).
exit /b 1

:after_clean

REM Task Scheduler потом крутится от SYSTEM, а репозиторий клонировал юзер. Git с 2.35+
REM блокирует операции на «чужих» репах (dubious ownership: «owned by CARPET\local but
REM current user is NT AUTHORITY\СИСТЕМА»). --system пишет в общесистемный gitconfig
REM (C:\ProgramData\Git\config), применяется для всех юзеров включая SYSTEM.
git config --system --add safe.directory "%ROOT:\=/%" >nul 2>&1
git config --system --add safe.directory "*" >nul 2>&1

REM Сброс к точной копии origin/main — на сервере не должно быть локальных коммитов.
REM Без этого `git pull --ff-only` потом ругается на diverging branches.
git fetch origin >nul 2>&1
git reset --hard origin/main >nul 2>&1

echo.
echo === [1/6] Checking tools ===
where java >nul 2>&1 || (echo X java not found & goto :err)
REM Maven ищем и запоминаем полный путь в deploy\local-tools.bat (не в git):
REM автообновление работает от SYSTEM и PATH пользователя не видит.
set "MVN="
if exist "%ROOT%\deploy\local-tools.bat" call "%ROOT%\deploy\local-tools.bat"
if not defined MVN for /f "delims=" %%i in ('powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\deploy\find-mvn.ps1"') do set "MVN=%%i"
if not defined MVN (echo X mvn not found & goto :err)
REM Редирект впереди, без скобок: путь вида «Program Files (x86)» ломал бы блок.
>"%ROOT%\deploy\local-tools.bat" echo set "MVN=%MVN%"
echo Maven: %MVN%
where node >nul 2>&1 || (echo X node not found & goto :err)
where psql >nul 2>&1 || (echo X psql not found & goto :err)
echo OK.

echo.
echo === [2/6] Creating database carpet_db (postgres/postgres) ===
psql -U postgres -h localhost -tAc "SELECT 1 FROM pg_database WHERE datname='carpet_db'" 2>nul | findstr /B "1" >nul
if errorlevel 1 (
    psql -U postgres -h localhost -c "CREATE DATABASE carpet_db ENCODING 'UTF8';" || goto :err
    echo Database created.
) else (
    echo Database already exists, skipping.
)

echo.
echo === [3/6] Building frontend (npm install + npm run build) ===
cd /d "%ROOT%\frontend"
if not exist node_modules (
    call npm install || goto :err
)
call npm run build || goto :err

echo.
echo === [4/6] Building backend jar (with frontend bundled) ===
cd /d "%ROOT%\backend"
call "%MVN%" clean package -DskipTests -q || goto :err
REM Сборка из setup считается актуальной — update.bat не будет пересобирать её зря.
for /f %%i in ('git rev-parse HEAD 2^>nul') do (echo %%i)>"%ROOT%\deploy\built.hash"

echo.
echo === [5/6] Registering auto-update task (every 5 minutes) ===
REM /RU SYSTEM — задача работает даже когда никто не залогинен и компьютер на батарее.
REM /RL HIGHEST — админ-права (для taskkill чужих процессов).
REM SYSTEM-user не имеет user-profile (нет %USERPROFILE%\.gitconfig), но git pull
REM по HTTPS без auth (публичное репо) работает.
schtasks /Delete /TN "CarpetOrdersAutoUpdate" /F >nul 2>&1
schtasks /Create /SC MINUTE /MO 5 /TN "CarpetOrdersAutoUpdate" /TR "\"%ROOT%\deploy\update.bat\"" /RL HIGHEST /RU SYSTEM /F >nul || goto :err

REM Дополнительно: убрать ограничения по питанию через PowerShell (schtasks /Create не умеет это напрямую)
REM Лимит 40 минут: без него повисший запуск (git или pg_dump ждут ввода) выполнялся
REM вечно, а планировщик не запускает новый экземпляр, пока идёт прежний.
powershell -NoProfile -Command "$t=Get-ScheduledTask -TaskName 'CarpetOrdersAutoUpdate'; $t.Settings.DisallowStartIfOnBatteries=$false; $t.Settings.StopIfGoingOnBatteries=$false; $t.Settings.ExecutionTimeLimit='PT40M'; Set-ScheduledTask -InputObject $t" >nul 2>&1

echo Task registered (SYSTEM user, no battery limits, no logon required).

REM Daily DB backup task (хранит последние 3 daily-дампа + 1 pre-update от update.bat).
schtasks /Delete /TN "CarpetOrdersBackup" /F >nul 2>&1
schtasks /Create /SC DAILY /ST 04:00 /TN "CarpetOrdersBackup" /TR "\"%ROOT%\deploy\backup.bat\"" /RL HIGHEST /RU SYSTEM /F >nul || goto :err
powershell -NoProfile -Command "$t=Get-ScheduledTask -TaskName 'CarpetOrdersBackup'; $t.Settings.DisallowStartIfOnBatteries=$false; $t.Settings.StopIfGoingOnBatteries=$false; $t.Settings.StartWhenAvailable=$true; Set-ScheduledTask -InputObject $t" >nul 2>&1
echo Daily backup task registered (04:00, keeps 3 days).

REM Автозапуск при старте Windows (после отключения электричества и т.п.).
REM Задержка 2 минуты — даём подняться PostgreSQL, иначе Spring падает на
REM подключении к БД. Если всё же упадёт — update.bat поднимет его в течение 5 минут.
schtasks /Delete /TN "CarpetOrdersStart" /F >nul 2>&1
schtasks /Create /SC ONSTART /DELAY 0002:00 /TN "CarpetOrdersStart" /TR "\"%ROOT%\deploy\start.bat\"" /RL HIGHEST /RU SYSTEM /F >nul || goto :err
powershell -NoProfile -Command "$t=Get-ScheduledTask -TaskName 'CarpetOrdersStart'; $t.Settings.DisallowStartIfOnBatteries=$false; $t.Settings.StopIfGoingOnBatteries=$false; $t.Settings.ExecutionTimeLimit='PT0S'; Set-ScheduledTask -InputObject $t" >nul 2>&1
echo Startup task registered (on boot, +2 min).

echo.
echo === [6/6] Starting application ===
call "%ROOT%\deploy\start.bat"

echo.
echo ============================================================================
echo READY. Open http://localhost:3000  (login: admin / foxy)
echo (port 8080 obychno zanyat EDB Postgres management UI, ispolzuem 3000)
echo Auto-update runs every 5 minutes via Task Scheduler.
echo Logs: %ROOT%\deploy\app.log
echo ============================================================================
goto :eof

:err
echo.
echo === SETUP FAILED. See messages above. ===
pause
exit /b 1
