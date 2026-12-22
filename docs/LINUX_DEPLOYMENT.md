# Commercial production deployment (Linux)

Target: a Linux host (Debian or Ubuntu LTS, or RHEL-compatible) with systemd, behind HTTPS.

**Status: prepared, not tested.** The files in `deploy/linux/` pass a shell syntax check, but they have not been run on a
Linux host. Before relying on them, run them on a staging host and record the result in `TESTING.md`.

## Layout

| Path | Contents | Owner |
|---|---|---|
| `/opt/veyra/app` | Application files (replaced on upgrade) | root, read-only to the service |
| `/var/lib/veyra/data` | `tracker.db`, `uploads/` (persistent, never replaced) | `veyra` |
| `/var/backups/veyra` | Timestamped backups | `veyra` |
| `/etc/veyra/veyra.env` | Configuration and secrets (mode 0640) | root:veyra |
| `/etc/systemd/system/veyra.service` | Service unit | root |

Data is outside the application folder, so an upgrade or a reinstall never touches it.

## Install

```bash
sudo ./deploy/linux/install.sh          # from the source tree
sudo nano /etc/veyra/veyra.env          # PUBLIC_URL, SECURE_COOKIES=1, mail settings when ready
sudo systemctl start veyra
systemctl status veyra
curl -s http://127.0.0.1:3000/api/health
```

Create the first administrator with `sudo -u veyra env DATA_DIR=/var/lib/veyra/data node /opt/veyra/app/scripts/create-admin.js`.

## HTTPS

`deploy/linux/Caddyfile` is an example reverse proxy. Caddy obtains and renews the certificate. Veyra listens only on
`127.0.0.1:3000`, and `SECURE_COOKIES=1` must be set when HTTPS is in front of it. Do not expose port 3000 directly.

## Operations

- **Restart / stop:** `systemctl restart veyra`. systemd sends SIGTERM, which closes the server cleanly within 20 seconds.
- **Logs:** `journalctl -u veyra -f`.
- **Backups:** run `deploy/linux/backup.sh` nightly, for example with a systemd timer as the `veyra` user. Set `KEEP_DAYS`
  to prune old folders; leave it unset to keep everything.
- **Upgrade:** copy the new source and run `install.sh` again. It backs up first, then replaces the application files and
  applies the additive migration. Restart the service afterwards.
- **Rollback:** reinstall the previous source; if the schema changed, restore the backup taken before the upgrade
  (see [DATABASE_BACKUP_AND_RESTORE.md](DATABASE_BACKUP_AND_RESTORE.md)) with the service stopped.

## Not yet in place

- Monitoring and alerting (no health probe is scheduled; `/api/health` is available for one).
- Log rotation (journald handles it by default).
- Off-host backup copies and a restore drill on a Linux host.
- Staging environment: the same steps should be run on a separate staging host before production.
- External email delivery: see [EMAIL_INTEGRATION.md](EMAIL_INTEGRATION.md).
