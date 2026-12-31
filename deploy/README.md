# Running it for a team

What is needed: a computer that is always on, such as a Raspberry Pi 4, and for use outside the home network a domain at
Cloudflare. A project with everything in it is a few megabytes, and one edit takes about a hundredth of a second.

On that computer: Linux with systemd, `git`, `curl`, `rsync`, and Node 22.18 or newer.

## 1. Install

As an ordinary user, not as root:

```bash
git clone https://github.com/Western-Formula-Racing/harness-designer.git harness-checkout
cd harness-checkout
./deploy/setup.sh
```

The first time it only makes `~/harness/settings.env`. Fill that in, then run `./deploy/setup.sh` again: it builds the app,
starts the server and makes both start with the computer. It says so if one command with `sudo` is still needed for that.

| In `~/harness` |                                                                                      |
| -------------- | ------------------------------------------------------------------------------------ |
| `settings.env` | The settings, explained in [server/README.md](../server/README.md)                   |
| `data`         | The projects. Never edit anything in it while the server runs                        |
| `backups`      | A copy every hour: all of the last two days, then the newest of each day for 60 days |
| `releases`     | The versions that were built. `current` points at the one that runs                  |

A copy with a damaged project in it has a file `damaged`. Where that is the newest of a day, the newest whole one of that
day is kept as well, and nothing gets too old while a project is damaged.

## 2. Try it at home

The example settings are for a home network, with `HARNESS_AUTH=open`: nobody signs in and everybody on the network can change
everything. **Use test drawings only.** Put the name of the computer in `HARNESS_ORIGIN`, exactly as it is typed in the browser.
In this mode the server refuses everything that comes through a tunnel or a proxy, so it cannot be put on the internet by
mistake.

## 3. Put it on the internet

The computer opens a connection to Cloudflare, so no port is opened on the router, and Cloudflare asks everybody to sign in
before a single request gets through. The order matters: **sign-in first, the address last.**

1. Have the domain at Cloudflare, with its DNS there.
2. In Zero Trust, under Access, add a self-hosted application for the address, such as `harness.example.org`. Allow a list of
   emails, never "Everyone". A session of one month is comfortable.
3. Copy its Application Audience (AUD) Tag and the name of the team into `settings.env`, with `HARNESS_AUTH=access`, and put the
   same emails in the file of `HARNESS_ALLOWED`. The server checks the sign-in of every request itself, and refuses to start
   while a setting is missing. Restart it: `systemctl --user restart harness`.
4. Install `cloudflared` as a service with the token of a new tunnel, and only then add the public address to the tunnel,
   pointing at `http://127.0.0.1:7100`.
5. Check it from a phone without Wi-Fi, in a private window: it must ask for the sign-in on `/` and on `/api/v1/me`, and an
   email that is not on the list must get no code.

**To take somebody off:** remove the email from the Access application and from the file. Their open windows close within seconds.

## 4. Keep the copies somewhere else

The hourly copies are on the same disk as the projects, and SD cards fail without warning. On another computer, regularly:

```bash
./deploy/fetch-backups.sh <user>@<server> ~/harness-backups
```

It only ever adds. To check a copy, or to put it back, see [server/README.md](../server/README.md#backup).

## 5. Update

```bash
~/harness/current/deploy/update.sh           # the newest version
~/harness/current/deploy/update.sh --back    # the one before
```

It builds the new version while the old one runs, copies the projects, and switches over in a second or two. The browsers come
back by themselves. If the new version does not start, the old one is put back. Nothing is updated without being asked.

## When something is wrong

```bash
systemctl --user status harness              # does it run?
tail -n 50 ~/harness/server.log               # what did it say?
curl -i http://127.0.0.1:7100/healthz        # 200: it runs and the disk takes what is written
cat ~/harness/.last-backup                   # when was the last good copy made?
```

A project shown as **Damaged** was changed on the disk by something other than the server. The others are not affected. To
take that one from a copy without a file `damaged`, with its number from `backup.log`:

```bash
systemctl --user stop harness
mv ~/harness/data/projects/<number> ~/damaged-project
cp -a ~/harness/backups/<newest whole copy>/projects/<number> ~/harness/data/projects/
systemctl --user start harness
```
