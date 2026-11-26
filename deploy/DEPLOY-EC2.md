# Deploying on AWS EC2 (Ubuntu) — step by step

This app is a **long-lived Node process** (Fastify + WebSocket) that also serves the built
React UI, plus **MySQL 8**. It is not serverless. One EC2 instance running both is the
simplest correct setup.

**Hard requirement:** the microphone only works on a secure origin. `https://your-domain`
works, `http://<ec2-ip>` does not. So you need a domain (or Cloudflare Tunnel as the
alternative in step 9).

---

## 0. What you need

| Thing | Recommendation |
|---|---|
| Instance | `t3.small` (2 vCPU / 2 GB) if you may run the local Whisper fallback; `t3.micro` is enough with Gemini only |
| OS | Ubuntu Server 24.04 LTS (x86_64) |
| Storage | 20 GB gp3 |
| Security group | inbound **22** (your IP), **80**, **443**. Do *not* open 8787 |
| Elastic IP | attach one so the public IP survives a stop/start |
| Domain | any cheap domain; an `A` record → the Elastic IP |
| Gemini key | from https://aistudio.google.com/apikey |

---

## 1. Point the domain at the instance

In your DNS provider create:

```
A    speech    <elastic-ip>    TTL 300
```

Wait until `ping speech.yourdomain.com` resolves to the IP. Do this first: Let's Encrypt
needs the name to resolve before Caddy can issue a certificate.

---

## 2. Base packages

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl ufw mysql-server

# Node 20 LTS or newer (the repo requires >= 20.11)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v && npm -v
```

Firewall (the AWS security group is the outer layer; this is the inner one):

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
```

---

## 3. Swap (recommended on 1 GB instances)

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

---

## 4. Create the database

```bash
sudo mysql
```

```sql
CREATE DATABASE speech_to_text CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'stt'@'localhost' IDENTIFIED BY 'REPLACE_WITH_A_STRONG_PASSWORD';
GRANT ALL PRIVILEGES ON speech_to_text.* TO 'stt'@'localhost';
FLUSH PRIVILEGES;
EXIT;
```

> If `utf8mb4_0900_ai_ci` is rejected, your MySQL is not 8.x — the schema needs MySQL 8.

---

## 5. Get the code onto the server

**Option A — GitHub** (recommended once the project is pushed to a repo):

```bash
sudo mkdir -p /opt/speech-to-text
sudo chown $USER:$USER /opt/speech-to-text
git clone <your-repo-url> /opt/speech-to-text
```

**Option B — copy from your laptop** (the project currently lives inside the Freebuff
workspace, which is not a git remote):

```bash
# run on your laptop, from the project root
rsync -az --exclude node_modules --exclude .cache --exclude .devdb \
      --exclude dist --exclude .env \
      ./ ubuntu@<elastic-ip>:/opt/speech-to-text/
```

Do not copy `node_modules` (native binaries), `.cache` (model weights), `.devdb` (local
MySQL data) or `.env`.

---

## 6. Configure environment

```bash
cd /opt/speech-to-text
cp .env.example .env
nano .env
```

Production values that matter:

```ini
PORT=8787
HOST=127.0.0.1          # Caddy proxies from the outside; never expose 8787 directly

DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=stt
DB_PASSWORD=REPLACE_WITH_A_STRONG_PASSWORD
DB_NAME=speech_to_text

STT_PROVIDER=google
GEMINI_API_KEY=AIza...your-key
GOOGLE_STT_MODEL=gemini-3.5-flash-lite   # verified on the free tier; try
                                         # gemini-3.5-transcribe for better Hinglish
```

Lock it down — the key and DB password live here:

```bash
chmod 600 .env
```

---

## 7. Install, migrate, build

```bash
cd /opt/speech-to-text
npm ci                 # installs both workspaces
npm run migrate        # creates sessions / segments / revisions
npm run build          # builds apps/web/dist and apps/api/dist
```

`npm run migrate` uses `tsx` (a dev dependency), so migrate **before** any `npm prune
--omit=dev`. If you want a lean image, run `npm prune --omit=dev` afterwards — the built
API does not need dev dependencies.

Quick sanity check before wiring up systemd:

```bash
node apps/api/dist/index.js
# in another SSH session:
curl -s http://127.0.0.1:8787/api/health
# expect: {"ok":true,"stt":{"name":"google-gemini","state":"ready",...},"web":true,...}
# Ctrl+C when it looks right
```

`"web":true` means the API found `apps/web/dist` and is serving the UI.

---

## 8. Run it as a service

```bash
sudo useradd --system --home /opt/speech-to-text --shell /usr/sbin/nologin app
sudo chown -R app:app /opt/speech-to-text
sudo mkdir -p /opt/speech-to-text/.cache && sudo chown app:app /opt/speech-to-text/.cache

sudo cp /opt/speech-to-text/deploy/speech-to-text.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now speech-to-text
systemctl status speech-to-text --no-pager
journalctl -u speech-to-text -f          # live logs, Ctrl+C to leave
```

If it restarts in a loop, the log says why — almost always `.env` (bad DB password) or a
missing `apps/api/dist`.

---

## 9. HTTPS in front of it

### Option A — Caddy (recommended, 2 minutes)

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy

sudo cp /opt/speech-to-text/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile      # replace speech.example.com with your domain
sudo systemctl reload caddy
journalctl -u caddy -f              # watch the certificate being issued
```

Caddy proxies WebSocket upgrades (`/ws/stream`) with no extra config, which is exactly
where plain nginx setups usually fail.

### Option B — no domain at all

Use a Cloudflare Tunnel from the instance instead:

```bash
cloudflared tunnel --url http://127.0.0.1:8787
```

It prints a free `https://….trycloudflare.com` URL that supports WebSockets. Good for a
demo; the URL changes every restart.

---

## 10. Verify like a user

```bash
curl -s https://speech.yourdomain.com/api/health
```

Then in Chrome/Edge (not a restricted corporate browser):

1. open `https://speech.yourdomain.com`
2. allow the microphone
3. speak a Hinglish sentence, pause — a final transcript appears in the history
4. rename it, edit a segment, restore a revision

Watch the server side while you do it: `journalctl -u speech-to-text -f` should show the
WebSocket session and no `[stt]` errors.

---

## 11. Updating the deployment

```bash
cd /opt/speech-to-text
sudo -u app git pull            # or rsync again
sudo -u app npm ci
sudo -u app npm run migrate     # safe to re-run; migrations are idempotent
sudo -u app npm run build
sudo systemctl restart speech-to-text
```

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Mic button does nothing, "permission denied" | You are on `http://` — the browser blocks `getUserMedia` off a secure origin. Use the HTTPS domain. |
| `502` from Caddy | The Node service is down: `systemctl status speech-to-text`, `journalctl -u speech-to-text -n 50`. |
| WebSocket connects then closes immediately | `curl https://…/api/health` works but `/ws` fails: check the proxy passes Upgrade headers (Caddy does; hand-written nginx needs `proxy_http_version 1.1` + `Upgrade`/`Connection`). |
| `[stt] STT_PROVIDER=google but GEMINI_API_KEY is empty` | Key not saved in `.env`, or the service started before you added it — `systemctl restart speech-to-text`. |
| `Gemini rejected the API key (400)` | Wrong/copied-with-space key. Re-copy from AI Studio. |
| `429` / finals missing during a long demo | Free-tier quota. Wait ~60 s, or set `STT_PROVIDER=local`. |
| Service killed (OOM) on a 1 GB box | You are running `STT_PROVIDER=local`. Use `google`, or size up / add swap. |
| `EADDRINUSE` | Another copy is already running: `ss -ltnp \| grep 8787`. |
| Build fails on `tsc` | `npm ci` did not finish; re-run it. Node must be >= 20.11. |
| `MySQL is not reachable` in the log | Wrong `DB_*` values, or MySQL not started: `sudo systemctl status mysql`. |
