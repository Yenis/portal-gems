# Running your own PortalGems server

PortalGems meets two devices at a **rendezvous** (mailbox) server to exchange
the short code, then moves the file directly or through a **transit relay** when
a direct connection is not possible. By default the app uses the PortalGems
server; you can also point it at the public community server or your own.

Running your own means you never depend on anyone else's uptime. Because every
file is end-to-end encrypted, your server only ever sees ciphertext - it cannot
read anything that passes through it. You need a small always-on machine; a
cheap VPS is plenty.

This guide targets **Ubuntu/Debian with a domain name** (the recommended setup:
a domain lets you serve `wss://` over TLS, which mobile requires - Android
blocks cleartext `ws://` by default). Substitute `relay.example.com` with your
subdomain and `you`/`wormhole` with your usernames as needed.

Both servers live on one hostname: the mailbox behind TLS at
`wss://relay.example.com/v1`, and the transit relay at
`tcp://relay.example.com:4001`.

---

## 1. DNS

Create a single **A record** pointing your subdomain at the VPS's public IP:

```
relay.example.com.   A   <your VPS public IP>
```

## 2. Install the servers

Both are maintained by the magic-wormhole project and run on Python 3:

```bash
sudo apt update && sudo apt install -y python3-venv
sudo useradd --system --create-home --shell /usr/sbin/nologin wormhole
sudo -u wormhole python3 -m venv /home/wormhole/venv
sudo -u wormhole /home/wormhole/venv/bin/pip install --upgrade pip
sudo -u wormhole /home/wormhole/venv/bin/pip install \
    magic-wormhole-mailbox-server magic-wormhole-transit-relay
```

## 3. Run them as systemd services

**Mailbox** - bound to localhost only; Caddy fronts it with TLS:

```bash
sudo tee /etc/systemd/system/wormhole-mailbox.service >/dev/null <<'EOF'
[Unit]
Description=Magic Wormhole mailbox (rendezvous) server
After=network.target

[Service]
User=wormhole
WorkingDirectory=/home/wormhole
ExecStart=/home/wormhole/venv/bin/twist --log-level=error wormhole-mailbox --port tcp:4000:interface=127.0.0.1 --channel-db=:memory:
# Never written to the swap file, and restarted if it ever grows past this.
MemorySwapMax=0
MemoryMax=300M
Restart=always

[Install]
WantedBy=multi-user.target
EOF
```

**`--channel-db=:memory:` keeps the open meeting slots, and the encrypted
messages waiting in them, in memory.** Without it they go into a file,
`relay.sqlite`, and the server spends its time waiting for the disk: about
ten messages a second on a fast one, against some seventy in memory. A
restart forgets the slots in use, and the people in them try again.
`MemorySwapMax=0` is the other half of it: a machine with swap (`swapon
--show`) could otherwise write that memory to the disk all the same.

A server set up before this has its database on the disk. "Moving the
database to memory" below changes it.

**Transit relay** - public on 4001 (the payload is already end-to-end
encrypted, so it needs no TLS):

```bash
sudo tee /etc/systemd/system/wormhole-transit.service >/dev/null <<'EOF'
[Unit]
Description=Magic Wormhole transit relay
After=network.target

[Service]
User=wormhole
ExecStart=/home/wormhole/venv/bin/twist --log-level=error transitrelay --port tcp:4001
Restart=always

[Install]
WantedBy=multi-user.target
EOF
```

**`--log-level=error` is what keeps the server from recording who used
it.** Without it the mailbox writes every HTTP request it receives to the
system journal - address, time, path and user agent - along with a line,
address included, for each connection it times out. Found on the PortalGems
server itself on 2026-10-11, which had been running without the flag.
Clients that come in through Caddy show up there as `127.0.0.1`, because
Caddy is the one connecting; anything that reaches the mailbox's own port
directly - a Symbian phone on the cleartext listener in the last section,
and every scanner on the internet - shows up under its real address. With
the flag only errors are written. Neither service is given `--usage-db` or
`--log-fd`, so nothing else is kept, and Caddy writes no access log unless
a `log` directive asks for one. See "What the server records" below for how
to check.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now wormhole-mailbox wormhole-transit
sudo systemctl status wormhole-mailbox wormhole-transit --no-pager
```

## 4. Caddy for automatic HTTPS (the `wss://` endpoint)

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy

sudo tee /etc/caddy/Caddyfile >/dev/null <<'EOF'
relay.example.com {
    reverse_proxy 127.0.0.1:4000
}
EOF
sudo systemctl restart caddy
```

Caddy fetches a Let's Encrypt certificate automatically (ports 80 and 443 must
be reachable). WebSocket upgrades pass through with no extra configuration.

**Already running another web server on port 80?** Caddy can serve the mailbox
on 443 without ever binding 80 - set a global `http_port` to an unused port so
it leaves 80 alone, and the certificate still issues via the TLS-ALPN challenge
on 443:

```bash
sudo tee /etc/caddy/Caddyfile >/dev/null <<'EOF'
{
    http_port 8080
}

relay.example.com {
    reverse_proxy 127.0.0.1:4000
}
EOF
sudo systemctl restart caddy
```

Your existing site on port 80 keeps working untouched.

## 5. Firewall

```bash
sudo ufw allow 22/tcp      # SSH (don't lock yourself out)
sudo ufw allow 80,443/tcp  # Caddy / TLS
sudo ufw allow 4001/tcp    # transit relay
# sudo ufw allow 4000/tcp  # cleartext mailbox, only if you serve legacy
                           # clients - see "Legacy clients" below
sudo ufw enable
```

> **Also open the ports in your VPS provider's firewall.** Most hosts (IONOS,
> Hetzner, AWS, DigitalOcean, ...) have their own cloud firewall / security
> group in front of the machine. `ufw` alone is not enough: open **443** and
> **4001** (and 80, 22) there too. The classic symptom is that 443 works (the
> cert issued, so the challenge reached Caddy) but the non-standard **4001** is
> silently dropped upstream even though `ufw status` shows it allowed.

## 6. Verify - before touching the app

The PortalGems engine speaks the same protocol and uses the same app id as the
reference `wormhole` CLI, so the CLI is the quickest way to prove your server
works. On your laptop, point both sides at your server:

```bash
# terminal A (sender)
wormhole --relay-url wss://relay.example.com/v1 \
         --transit-helper tcp:relay.example.com:4001 \
         send somefile.txt

# terminal B (receiver) - use the code the sender prints
wormhole --relay-url wss://relay.example.com/v1 \
         --transit-helper tcp:relay.example.com:4001 \
         receive <code>
```

If that round-trips, the server is fully operational. Health checks:

```bash
curl -I https://relay.example.com          # Caddy up + valid cert
sudo journalctl -u wormhole-mailbox -f     # live mailbox log
```

## What the server records

Set up as above, nothing about its users. To check a running server rather
than take that on trust:

```bash
# Should show errors only - no request lines, no addresses, no "app prune".
sudo journalctl -u wormhole-mailbox -n 50 --no-pager -a -o cat
sudo journalctl -u wormhole-transit -n 50 --no-pager -a -o cat
# Should show certificate housekeeping only.
sudo journalctl -u caddy -n 50 --no-pager
# Should print nothing: no `log` directive, so no access log.
grep -n 'log' /etc/caddy/Caddyfile
# "Logging: on" means blocked packets are written down with their source.
sudo ufw status verbose
```

Three things sit outside the wormhole software:

- **Entries from before the flag was added stay in the journal** until
  they age out. `sudo journalctl --rotate && sudo journalctl
  --vacuum-time=1s` removes everything archived - for every service on the
  machine, not only these two.
- **`ufw` logs the packets it blocks**, source address included, when its
  logging is on (the default is "low"). Those are connections that were
  refused, not users of the server; `sudo ufw logging off` stops it.
- **The hosting provider** may keep network records of its own.

The mailbox still has to know each connection's address for as long as the
connection lasts. It holds the open meeting slots and the encrypted messages
waiting in them, without addresses, until both sides are done or the slot
expires, and it holds them in memory. To check that none of it reaches the
disk:

```bash
# Both should print 0: swap allowed to the mailbox, and swap it has used.
cat /sys/fs/cgroup/system.slice/wormhole-mailbox.service/memory.swap.{max,current}
# Should print nothing: no database file is open.
sudo ls -l /proc/$(systemctl show -p MainPID --value wormhole-mailbox)/fd | grep sqlite
```

### Moving the database to memory

For a server whose mailbox still writes `relay.sqlite`. This adds a file
beside the unit and leaves the unit itself alone. Copy the unit's own
`ExecStart` line (`systemctl cat wormhole-mailbox`) and add the option at its
end; the one below is for a server with legacy clients. Exchanges under way
at that moment have to be tried again.

```bash
sudo mkdir -p /etc/systemd/system/wormhole-mailbox.service.d
sudo tee /etc/systemd/system/wormhole-mailbox.service.d/memory.conf >/dev/null <<'EOF'
[Service]
ExecStart=
ExecStart=/home/wormhole/venv/bin/twist --log-level=error wormhole-mailbox --port tcp:4000 --channel-db=:memory:
MemorySwapMax=0
MemoryMax=300M
EOF
sudo systemctl daemon-reload
sudo systemctl restart wormhole-mailbox
```

Run the two checks above, and a transfer. Then the old file can go:
`sudo rm /home/wormhole/relay.sqlite`. To undo it all, remove `memory.conf`,
then `daemon-reload` and restart.

## How much it carries

`scripts/server-load-test.sh` measures that on the server itself, beside the
running services and without touching them. It starts a second mailbox and a
second Caddy, plays 50, 100, 250 and 500 open chats, stops when replies take
longer than a second, and removes what it made. It takes about five minutes.
The PortalGems server, with one processor and 856 MB of memory, carries 250
chats that are all busy at once with ease, and is short of memory at 500.

```bash
# on your computer, in the repository
scp scripts/server-load-test.sh scripts/mailbox-load.py root@relay.example.com:/root/
# on the server
bash /root/server-load-test.sh
```

## 7. Point the app at it

In **Settings -> Connection server**, choose **Custom** and enter:

- **Rendezvous URL:** `wss://relay.example.com/v1`
- **Transit relay URL:** `tcp://relay.example.com:4001`

Leave a field blank to keep the public default for just that server. Every
device you want to connect must use the **same** rendezvous server. Because
PortalGems keeps the standard magic-wormhole app id, the reference `wormhole`
CLI pointed at your server interoperates too.

### Making it the built-in "PortalGems" option

The picker's **PortalGems** entry is hidden until its URLs are real. To turn it
on, set both constants in
[`packages/core/src/servers.ts`](../packages/core/src/servers.ts) to your
deployed addresses:

```ts
export const PORTALGEMS_RENDEZVOUS_URL = 'wss://relay.example.com/v1';
export const PORTALGEMS_TRANSIT_URL = 'tcp://relay.example.com:4001';
```

Once they no longer contain `example`, the option appears automatically and can
be made the default in `DEFAULT_SERVER_SETTINGS`.

---

**Tip:** keep the subdomain generic (`relay.`) rather than tying it to a
specific host, so you can move the VPS later without breaking installed apps.

For the no-domain case (IP only): use `ws://<IP>:4000/v1` and
`tcp://<IP>:4001`. This works on desktop, but Android blocks cleartext `ws://`
by default - prefer a domain (a free one, e.g. DuckDNS, is enough) so the
mobile app can use `wss://`.

## Troubleshooting

Symptoms we actually hit, and their fixes:

- **`wormhole-mailbox` shows `Active: failed (Result: exit-code)` / crash-loops
  ("Start request repeated too quickly").** Without `--channel-db=:memory:` it
  wants to create `relay.sqlite` in its working directory, and systemd's
  default, `/`, is not writable for it. Use the unit from step 3, then `sudo systemctl reset-failed wormhole-mailbox` and restart. Read
  the real error with `sudo journalctl -u wormhole-mailbox -n 30 --no-pager`.
- **The cert never issues.** Ports 80/443 aren't reachable, or DNS doesn't point
  at this box. Confirm `getent hosts <domain>` matches the VPS IP, that 80+443
  are open in *both* `ufw` and the provider firewall, and watch
  `sudo journalctl -u caddy -f` for the ACME result.
- **443 works but 4001 doesn't** (transfers connect but stall, or only work on
  the same Wi-Fi). The transit relay port is blocked upstream - open **4001** in
  your VPS provider's cloud firewall, not just `ufw`.
- **443 works but 4000 doesn't**, after enabling the cleartext mailbox for
  legacy clients: same cause, same fix, open **4000** upstream as well.
- **Desktop connects but a phone won't.** The phone is refusing cleartext
  `ws://`. Serve the mailbox over `wss://` (steps 3-4); that is the whole reason
  TLS is recommended.
- **Confirm the two services are actually listening where you expect:**
  `sudo ss -ltnp | grep -E ':4000|:4001'` - the mailbox on `127.0.0.1:4000`
  (behind Caddy, or `0.0.0.0:4000` if you serve legacy clients) and the relay
  on `0.0.0.0:4001`.
- **Everything works until the machine reboots.** `systemctl start` does not
  survive a restart; only `systemctl enable` does. Check with
  `systemctl is-enabled wormhole-mailbox wormhole-transit ufw` - all three
  should say `enabled`.


## Legacy clients (Symbian, and anything else without modern TLS)

The Symbian client in `packages/app-symbian` cannot use `wss://` at all.
Symbian OS 9.x speaks TLS 1.0 against a root store frozen in 2009; it will
never negotiate with a current endpoint, and no amount of work on the client
changes that. The transit relay is already plaintext on 4001 and needs
nothing, but the mailbox sits behind Caddy on `127.0.0.1:4000` and is
unreachable.

The fix is to let the **same mailbox process** also listen in the clear.
This matters: two mailbox processes would keep two separate channel
databases, so a phone on the plaintext port and a desktop on the TLS port
would never see each other's nameplates. One process, two ways in.

Change the unit from step 2:

```ini
# was: --port tcp:4000:interface=127.0.0.1
ExecStart=/home/wormhole/venv/bin/twist --log-level=error wormhole-mailbox --port tcp:4000 --channel-db=:memory:
```

```sh
sudo systemctl daemon-reload
sudo systemctl restart wormhole-mailbox
sudo ufw allow 4000/tcp
```

**Open 4000 in the provider's cloud firewall too.** `ufw` is not the only
thing in the way, and this port hits the same trap 4001 does: `ss` shows the
mailbox listening on `0.0.0.0:4000`, `ufw status` shows it allowed, and
connections from outside still time out because the host's firewall drops
them upstream. Verify from somewhere else entirely:

```sh
curl -sS -o /dev/null -w "%{http_code}\n" http://<your-server>:4000/
```

A timeout means the provider firewall; `200` means you are through.

Caddy keeps working unchanged - it proxies to `127.0.0.1:4000`, which a
wildcard bind still answers. So `wss://relay.example.com/v1` continues to
serve the desktop and Android apps, and `ws://relay.example.com:4000/v1`
serves the phone, both on the same channels.

**What this costs.** Anyone watching the network sees which code slot a
legacy client used and when. They do not see the key or the file: the
SPAKE2 exchange is safe in the clear - that is the entire point of a PAKE -
and the payload is end-to-end encrypted over a relay that was already
plaintext by design. The exposure is metadata for clients that opt into the
cleartext port, and nothing changes for clients using `wss://`.

If you would rather not open it permanently, open it for a test and close it
again; the phone reads its server from `E:\PortalGems\server.txt` and can be
pointed elsewhere without a rebuild.
