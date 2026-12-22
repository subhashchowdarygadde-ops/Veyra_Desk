# Portable Windows deployment

For an internal Windows server or a laptop. Commercial production runs on Linux: see [LINUX_DEPLOYMENT.md](LINUX_DEPLOYMENT.md).

**Tested:** install, start, health check, stop, and upgrade with backup, on Windows 11 with Windows PowerShell 5.1, Node.js 26
(run from a temporary folder on port 3222; the live database was not used). Not yet tested on Windows Server.

## Requirements

- Windows 10 or 11, or Windows Server 2019 or later.
- Node.js 22.13 or later (LTS), on PATH.
- Windows PowerShell 5.1 (included) or PowerShell 7.

## Install (fresh)

Run from the `deploy\windows` folder of the source:

```powershell
.\install.ps1 -InstallDir C:\Apps\Veyra -DataDir D:\VeyraData
```

- `-DataDir` must be outside the source and install folders. It holds `tracker.db` and `uploads\`.
- A fresh install creates an empty database. No demo or pilot data is loaded.
- `C:\Apps\Veyra\config\veyra.env` is created from the template. Review `PORT`, `HOST` and `PUBLIC_URL` before starting.
- Create the first administrator: `node scripts\create-admin.js` (run from `C:\Apps\Veyra`).

## Start and stop

```powershell
cd C:\Apps\Veyra
.\start.ps1      # starts in the background, waits for /api/health, writes run\veyra.pid
.\stop.ps1       # stops only the process in run\veyra.pid, after checking it is the Veyra server
```

- Logs: `logs\server.log` and `logs\server.err.log`.
- `stop.ps1` requests a close first. Node on Windows cannot receive a graceful signal in a background process, so after
  about ten seconds the process is ended. Committed data is kept; an interrupted write is rolled back on the next start.
  If you start Veyra in a console window instead, Ctrl+C there is the graceful stop.
- Starting from a script that waits on the child's output can hang the calling shell. Start Veyra from its own
  PowerShell window, as shown above.

## Upgrade

Copy the new source, then run install.ps1 with the same `-DataDir`:

```powershell
.\install.ps1 -InstallDir C:\Apps\Veyra -DataDir D:\VeyraData
```

Before anything changes, the installer takes a consistent backup into `D:\veyra-backups\<timestamp>` (or `-BackupDir`).
It then replaces the application files, keeps `config\veyra.env`, and applies the additive schema migration. Stop Veyra
before upgrading, and restart it afterwards with `.\start.ps1`.

## Backup and restore

- Backup: `node scripts\backup.js D:\veyra-backups\manual-1` (the folder must be new or empty). It contains a consistent
  database copy, the uploads, and a manifest with checksums.
- Restore: see [DATABASE_BACKUP_AND_RESTORE.md](DATABASE_BACKUP_AND_RESTORE.md). Restores go to a new file first. Stop Veyra
  before putting a restored file in place.

## Troubleshooting

- "Node.js was not found": install Node.js LTS and open a new terminal.
- "Veyra did not become healthy": read `logs\server.err.log`. A port already in use is the usual cause; change `PORT` in
  `config\veyra.env`.
- Port 3000 is the default. Keep `HOST=127.0.0.1` unless the server is meant to be reached from the network, and then
  serve it through HTTPS (see the Linux guide for the proxy example).
