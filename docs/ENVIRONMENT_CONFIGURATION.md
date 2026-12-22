# Environment configuration

`scripts/local.sh` reads `config/veyra.env`. The file is private and is ignored by source control. Start from `.env.example`. Write one `NAME=value` per line, without quotes.

| Name | Used here | Default | Purpose |
|---|---|---|---|
| `DATA_DIR` | full path of `VEYRA_DESK/data` | `./data` | Folder for `tracker.db` and `uploads/`. Keep it out of synced folders |
| `PORT` | 3500 | 3000 | Port of the website and API |
| `HOST` | 127.0.0.1 | 127.0.0.1 | Only this laptop can connect. Keep it unless HTTPS is in front |
| `PUBLIC_URL` | http://127.0.0.1:3500 | http://127.0.0.1:3000 | Address used in links sent by email |
| `SECURE_COOKIES` | 0 | off | Set to 1 only behind HTTPS |
| `SESSION_HOURS` | 8 | 8 | Hours without activity before sign-out |
| `MAIL_PROVIDER` | none | none | `none` sends nothing. `resend` sends invitation email |
| `MAIL_FROM` | empty | empty | Sender on a verified domain |
| `RESEND_API_KEY` | empty | empty | Secret. Was not in the backup |
| `RESEND_WEBHOOK_SECRET` | empty | empty | Secret. Was not in the backup |

Without the Resend values, everything works except email. Invitation links are shown once to the administrator, who passes them on.
To enable email, follow [EMAIL_INTEGRATION.md](EMAIL_INTEGRATION.md).

`config/test-credentials.env` holds the local test sign-in. The server does not read it.
Never put passwords, keys or tokens in the documentation.
