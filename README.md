## Tattler

Tattler delivers events from the PHP API to [Socket.IO](https://socket.io/) clients through Redis.

### Local development

For a new checkout, copy `.env.example` to `.env` and set `JWT_SECRET` to the development key used by local PHP. Git ignores `.env` and Docker excludes it from the build context. Keep the example free of secrets.

Run `npm start` to start Tattler and Redis with [Docker Compose](#local-docker). Run `npm stop` to shut down both services.

### Standalone Node

For development outside Docker, use Node.js 24.24.0 and put `redis-server` on your PATH. The tests start two clusters and a temporary Redis instance on loopback with persistence disabled.

```sh
nvm install
nvm use
npm ci
npm test
```

With a local Redis server running, use `npm run dev` for automatic restarts on code changes or `node server.js` for a single run. Press Ctrl+C to stop the foreground process. Standalone Node loads the project’s `.env` unless `NODE_CONFIG_DIR` selects an external configuration directory. Existing environment variables take precedence.

For standalone Node, `NODE_CONFIG` in the example binds Tattler to `127.0.0.1:58008` and connects to Redis at `localhost:6379`. Set `NODE_CLUSTERED=1` for multiple workers. The worker count defaults to the available parallelism and can be overridden with `app.workers`.

`REDIS_HOST` overrides `redis.host` and `JWT_SECRET` overrides `jwt.token`. Tattler uses the same key to verify WebSocket JWTs and authenticate HTTP requests. Setting either variable to an empty or whitespace-only value stops startup.

Use `npm ci --omit=dev` for a server-only installation and `npm audit --omit=dev` to check it. The full test install includes the original Socket.IO 2.5 client for Board Mobile compatibility. Its legacy `parseuri` dependency is only used with local test URLs.

### Local Docker

After setting `JWT_SECRET` in `.env`, start Tattler and a disposable Redis instance from the repository root. Compose passes the key to Tattler at runtime and defaults `REDIS_HOST` to the service name `redis`. Leave `REDIS_HOST` unset to use the bundled Redis instance.

```sh
npm start
curl -fsS http://127.0.0.1:58008/ready
docker compose logs -f tattler
```

`npm start` builds the image and waits for both services to become healthy. Use `npm stop` to remove the containers and discard local Redis data. Tattler binds to the host loopback interface on port 58008. Stop any standalone Tattler using this port first. Redis has no published host port.

For local PHP set `apiAddress = http://127.0.0.1:58008` and `wsAddress = ws://127.0.0.1:58008`. If the browser or the application's security policy requires WSS, point a TLS reverse proxy at the same loopback port.

Run the full suite in a separate container. The test target includes Redis and the legacy and current Socket.IO clients.

```sh
docker build --target test -t tattler:test .
docker run --rm --init --network none tattler:test
```

### Runtime image

```sh
docker build --platform linux/arm64 -t tattler:local .
```

The default target runs `node server.js` as the unprivileged `node` user, with one worker by default. It listens on port 58008 and checks `/ready`. Set `REDIS_HOST` and inject `JWT_SECRET` at runtime. The Redis port defaults to 6379. The image contains only `docker/production.json` as its configuration. Keep the key out of build arguments and image layers.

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
