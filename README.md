## Tattler

Tattler delivers events from the PHP API to [Socket.IO](https://socket.io/) clients through Redis.

### Local development

Use Node.js 24.24.0 and put `redis-server` on your PATH. The tests start two clusters and a temporary Redis instance on loopback with persistence disabled.

```sh
nvm install
nvm use
npm ci
npm test
```

The systemd unit starts `/usr/bin/node` directly. Check its version separately from the one selected by nvm.

To run the server, configure `app.port`, `redis.host`, `redis.port` and `jwt.token` in an ignored `config/local.json` or via `NODE_CONFIG`. Set `app.host` to `127.0.0.1` for local development. Start with `node server.js`. Set `NODE_CLUSTERED=1` for multiple workers. The worker count defaults to the available parallelism and can be overridden with `app.workers`.

Use `npm ci --omit=dev` for a server-only installation and `npm audit --omit=dev` to check it. The full test install includes the original Socket.IO 2.5 client for Board Mobile compatibility. Its legacy `parseuri` dependency is only used with local test URLs.

### Local Docker

From the repository root, start Tattler and an isolated, disposable Redis instance with Docker Compose.

```sh
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:58008/ready
docker compose logs -f tattler
```

Use `docker compose down` to stop both services. Tattler binds to the host loopback interface on port 58008. Stop any standalone Tattler using this port first. Redis has no published host port.

For local PHP set `apiAddress = http://127.0.0.1:58008` and `wsAddress = ws://127.0.0.1:58008`. Compose mounts `config/default.json` read-only to supply the development JWT key. The PHP secret must match. Keep this key local. If the browser or the application's security policy requires WSS, point a TLS reverse proxy at the same loopback port.

Run the full suite in a separate container. The test target includes Redis and the legacy and current Socket.IO clients.

```sh
docker build --target test -t tattler:test .
docker run --rm --init --network none tattler:test
```

### Runtime image

```sh
docker build --platform linux/arm64 -t tattler:local .
```

The default target runs `node server.js` as the unprivileged `node` user, with one worker by default. It listens on port 58008 and checks `/ready`. Supply `redis.host` and `jwt.token` at runtime through `NODE_CONFIG`. The Redis port defaults to 6379. The image contains only `docker/production.json` as its configuration. Use runtime secret injection for the JWT key and keep it out of build arguments and image layers.

### Clustering

Workers share one HTTP port. Node.js distributes new TCP connections with `cluster.SCHED_RR` regardless of the source IP. Each open WebSocket stays on its worker. A burst of new connections can produce unequal counts while workers are busy.

Use `transports: ['websocket']` on every Socket.IO client, including 2.5. HTTP long-polling is disabled because its requests can land on different workers. The PHP HTTP API continues to accept JSON. All workers and instances in one deployment need the same Redis endpoint and JWT secret.

### Delivery

- `GET /` checks HTTP liveness. Use `GET /ready` for routing. Workers start listening once Redis and the Socket.IO adapter are ready. During a Redis disconnection, `/ready` returns 503.
- Send both POST requests as `application/json` with the shared `secret` in the body.
- `POST /tattler/rooms` stores the complete list of allowed rooms for a socket in one Redis key with a 30-second TTL. This limits the time to subscribe. Existing subscriptions last until unsubscribe or disconnect.
- Socket.IO 2.5 and 4.8 clients can connect with an HS256 JWT in the `token` query parameter or a Bearer token in the `Authorization` header. Prefer `socket.id` when registering. The Engine.IO ID remains supported for existing clients. Wait for the optional `subscribe` acknowledgement with `error: false` before assuming membership.
- `POST /tattler/emit` sends to the room through the Redis adapter even when there are no local subscribers. HTTP 200 means the event was submitted to Socket.IO. It does not confirm receipt by a browser.

Keep the HTTP and WebSocket endpoints on the same generation of Tattler. The previous version stored subscription grants under different Redis keys.

### Traffic logs

Each worker writes one JSON line per event to stdout. Set `TATTLER_METRICS_ENV` to a label shared by a deployment (for example `us` or `eu`). It defaults to `NODE_ENV` or `default`. Set `TATTLER_METRICS=off` to disable traffic logging and connection sampling.

| Type | When logged | Extra fields |
| --- | --- | --- |
| `connection.open` | Each authenticated Socket.IO connection, including reconnects | `EngineIO` (3 for legacy clients, 4 for current clients) |
| `connection.close` | Each observed disconnect | |
| `message.in` | Once per validated publication, before calling Socket.IO | `PayloadBytes` |
| `message.out` | Once per recipient socket on its own worker, including broadcasts from Redis | `PayloadBytes` |
| `connections.active` | At each UTC minute boundary, including idle minutes | `Worker` (hostname and PID), `Count` (local sockets in the default namespace) |

`Timestamp` uses UTC in `YYYY-MM-DD HH:mm:ss` format, for example `2026-12-16 15:24:03`. `PayloadBytes` measures the UTF-8 serialization of the JSON `bag`, excluding framing, compression and the HTTP envelope. Outgoing records represent send attempts. Browser receipt would require an acknowledgement. Room notices and protocol traffic are excluded. Records omit payload contents, rooms, tokens and client identifiers.

After forwarding these logs to CloudWatch Logs, use Logs Insights to sum the worker samples for each minute. Shorter peaks can fall between samples.

```text
filter Type = "connections.active"
| fields substr(Timestamp, 0, 16) as minute
| stats sum(Count) as activeSockets by Environment, minute
| sort minute asc
```

For a daily [Pusher Channels](https://pusher.com/channels/pricing/) estimate, count both `message.in` and `message.out` records, assuming one API publication per input and one delivery per socket send.

### Client rollout

Upgrade Tattler before switching web clients to Socket.IO 4. Keep `allowEIO3: true` and the existing endpoint while installed Board Mobile versions still use Socket.IO 2.5. Legacy clients subscribe without a callback. New clients wait for the acknowledgement. Run `npm test` to check that both receive the same event from a second server.
