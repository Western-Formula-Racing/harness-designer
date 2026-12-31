# The live editing server

Keeps the list of edits of every project, and hands them to everybody who has the project open. It speaks what
[`src/collab/types.ts`](../src/collab/types.ts) says and never looks into a drawing.

One Node process, one folder with the projects. Node 22.18 or newer runs it as it is, there is no build:

```bash
cd server
npm ci --omit=dev
```

It needs this folder and `src/collab/types.ts` beside it, as in the repository.

## Trying it out on a home network

Nobody signs in: whoever can reach the machine can change everything. For test drawings only. It refuses every request
that came through a proxy or a tunnel.

```bash
HARNESS_AUTH=open \
HARNESS_DATA=/srv/harness/data \
HARNESS_APP=/srv/harness/app \
HARNESS_HOST=0.0.0.0 \
HARNESS_ORIGIN=http://192.168.1.20:7100,http://harness.local:7100 \
node main.ts
```

## Behind Cloudflare Tunnel and Access

```bash
HARNESS_AUTH=access \
HARNESS_ACCESS_TEAM=team-name \
HARNESS_ACCESS_AUD=application-audience-tag \
HARNESS_ALLOWED=/srv/harness/allowed.txt \
HARNESS_DATA=/srv/harness/data \
HARNESS_APP=/srv/harness/app \
HARNESS_ORIGIN=https://harness.example.org \
node main.ts
```

The tunnel points at `http://127.0.0.1:7100` and passes the public host name on, which is what it does unless told
otherwise.

| Setting               |                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HARNESS_AUTH`        | `access` or `open`. There is no default                                                                                                                            |
| `HARNESS_DATA`        | The folder with the projects. Made when it is not there                                                                                                            |
| `HARNESS_ORIGIN`      | The address people open, exactly as in the browser and without a slash at the end. `open` takes several, separated by commas                                       |
| `HARNESS_APP`         | The folder of the built app, which has to be built with `base: "/"`. A new build is picked up without a restart. Without this setting only projects are handed out |
| `HARNESS_HOST`        | The address to listen on, `127.0.0.1` when not set                                                                                                                 |
| `HARNESS_PORT`        | `7100` when not set                                                                                                                                                |
| `HARNESS_ACCESS_TEAM` | The part before `.cloudflareaccess.com`                                                                                                                            |
| `HARNESS_ACCESS_AUD`  | The Application Audience (AUD) Tag of the Access application                                                                                                       |
| `HARNESS_ALLOWED`     | Optional second gate: a file with one email per line, `#` for remarks. Taking somebody off closes their windows within seconds                                     |

Send it `SIGTERM` to stop it. It tells everybody, finishes what it is writing and ends with 0. If it is killed instead,
nothing that was shown as saved is lost.

`GET /healthz` writes and flushes a file and answers 200, or 503 when the disk does not take it. It answers only on the
machine itself.

## Backup

```bash
HARNESS_DATA=/srv/harness/data node main.ts --backup /mnt/usb/harness-2026-12-31
node main.ts --check /mnt/usb/harness-2026-12-31
```

`--backup` works while the server runs. The folder must be new. It ends with 1 when a project is damaged, or has lost
edits at the end that a snapshot still knows of. Such a project is copied as it is, and the others all the same.
`--check` works on a backup or on the data folder and changes nothing.

To put a backup back: stop the server, move the data folder away, copy the backup to its place, start the server. It
notices that it runs on a copy and makes every open browser load its drawing again. The same goes for the folder of a
single project, however often the same copy is put back. While the disk does not take the note about it, that project
stays closed.

## The files

```
server.json               which start this is, and whether the last stop was a proper one
people.json               who is who. The only place with emails
lock                      held by the running server. A lock left by a crash does not count
projects/<id>/meta.json   name, since when it is in the Deleted list, and whether it was just put back from a copy
projects/<id>/log.ndjson  the truth: the drawing it began with, then one edit per line, each with a checksum
projects/<id>/snapshot.json   the drawing at some number, to open faster. May be deleted
```

Nothing is ever taken out of a log, and deleting a project only marks it.

A project whose files are not what was written is shown as damaged and cannot be opened. The others go on.
`--check` says which edit is wrong. Its files are never changed, so they can be repaired by hand or taken from a backup.

## Tests

```bash
npm test
npm run typecheck
```

They start servers on ports 7100 to 7149 of this machine only. `HARNESS_TEST_PORTS=7600` moves them to 7600 to 7649.
