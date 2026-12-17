'use strict';

const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {on, once} = require('node:events');
const {randomBytes, createHmac} = require('node:crypto');
const {fork, spawn, spawnSync} = require('node:child_process');
const {createServer} = require('node:net');
const {setTimeout: delay} = require('node:timers/promises');
const {join} = require('node:path');
const io2 = require('socket.io-client-v2');
const {io: io4} = require('socket.io-client');
const {Server} = require('socket.io');
const {createAdapter} = require('@socket.io/redis-adapter');
const {createClient} = require('@redis/client');
const createTattler = require('../lib/tattler/modules/tattler');
const {createMetrics} = require('../lib/tattler/metrics');
const withMetrics = require('../lib/tattler/with-metrics');

const host = '127.0.0.1';
const secret = randomBytes(32).toString('hex');
const previousSecret = randomBytes(32).toString('hex');
const root = 'app';
const room = 'Engagement:a1';
const children = [];
let a, b, redis, redisPort;

function token(key = secret, ttl = 60)
{
	const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
	const body = encode({alg: 'HS256', typ: 'JWT'}) + '.' + encode({exp: Math.floor(Date.now() / 1000) + ttl});
	return body + '.' + createHmac('sha256', key).update(body).digest('base64url');
}

async function freePort()
{
	const server = createServer().listen(0, host);
	await once(server, 'listening');
	const {port} = server.address();
	server.close();
	await once(server, 'close');
	return port;
}

async function start(command, args, env)
{
	const child = spawn(command, args, {env, stdio: ['ignore', 'ignore', 'inherit']});
	await once(child, 'spawn');
	children.push(child);
	return child;
}

async function stop(child)
{
	if (child.exitCode === null && child.signalCode === null) {
		const stopped = once(child, 'exit');
		child.kill();
		await stopped;
	}
}

function startRedis()
{
	return start('redis-server', ['--bind', host, '--port', String(redisPort), '--save', '', '--appendonly', 'no']);
}

function clusterEnv(port, redisPort, {token, jwtSecret, configHost, redisHost})
{
	const config = {
		app: {host, port, workers: 2},
		redis: {host: configHost, port: redisPort},
		jwt: {token}
	};
	return {
		JWT_SECRET: jwtSecret,
		REDIS_HOST: redisHost,
		NODE_CONFIG_DIR: __dirname,
		NODE_CONFIG: JSON.stringify(config),
		NODE_CLUSTERED: '1',
		SUPPRESS_NO_CONFIG_WARNING: 'true'
	};
}

async function startTattler(redisPort, options)
{
	const port = await freePort();
	await start(process.execPath, [join(__dirname, '..', 'server.js')], clusterEnv(port, redisPort, options));
	const url = 'http://' + host + ':' + port;
	await waitForStatus(url, 200);
	return url;
}

async function waitForStatus(url, status)
{
	for (let attempt = 0; attempt < 100; attempt++) {
		const response = await fetch(url + '/ready', {signal: AbortSignal.timeout(1000)}).catch(() => null);
		if (response?.status === status) {
			return;
		}
		await delay(50);
	}
	throw new Error('Readiness never returned ' + status);
}

before(async () =>
{
	redisPort = await freePort();
	redis = await startRedis();
	a = await startTattler(redisPort, {jwtSecret: secret, token: previousSecret, redisHost: host, configHost: '127.0.0.2'});
	b = await startTattler(redisPort, {token: secret, configHost: host});
});

after(async () =>
{
	for (const child of children) {
		if (child !== redis) {
			await stop(child);
		}
	}
	if (redis) {
		await stop(redis);
	}
});

async function post(server, route, data, status = 200)
{
	const response = await fetch(server + '/tattler/' + route, {
		method: 'POST',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({secret, root, ...data}),
		signal: AbortSignal.timeout(2500)
	});
	assert.equal(response.status, status);
	return response.json();
}

function register(socketId, rooms, sessionId = 'user')
{
	return post(b, 'rooms', {client: {socketId, sessionId}, rooms});
}

async function connect(t, client, url = a)
{
	const socket = client(url, {transports: ['websocket'], query: {token: token()}, reconnection: false, forceNew: true});
	t.after(() => socket.disconnect());
	await once(socket, 'connect', {signal: AbortSignal.timeout(3000)});
	return socket;
}

function action(socket, name, room)
{
	return new Promise(resolve => socket.emit(name, room, resolve));
}

function assertInvalidConfig(options, error)
{
	const env = clusterEnv(0, redisPort, options);
	const result = spawnSync(process.execPath, [require.resolve('../lib/tattler/config')], {env, encoding: 'utf8'});
	assert.equal(result.status, 1);
	assert.match(result.stderr, error);
	assert.ok(!result.stderr.includes(secret));
}

test('rejects a missing key or a blank JWT_SECRET even when jwt.token is configured', () =>
{
	for (const keys of [{}, {jwtSecret: '', token: secret}, {jwtSecret: '   ', token: secret}]) {
		assertInvalidConfig({configHost: host, ...keys}, /requires a non-empty JWT_SECRET/);
	}
});

test('rejects a missing Redis host or a blank REDIS_HOST even when redis.host is configured', () =>
{
	for (const hosts of [{}, {redisHost: '', configHost: host}, {redisHost: '   ', configHost: host}]) {
		assertInvalidConfig({jwtSecret: secret, ...hosts}, /requires a non-empty REDIS_HOST/);
	}
});

test('JWT_SECRET overrides jwt.token for WebSocket and HTTP authentication', {timeout: 8000}, async t =>
{
	await Promise.all([connect(t, io4, a), connect(t, io4, b)]);
	await post(a, 'emit', {room, bag: {handler: 'updated'}});
	await post(a, 'emit', {secret: previousSecret, room, bag: {handler: 'updated'}}, 403);

	const socket = io4(a, {transports: ['websocket'], query: {token: token(previousSecret)}, reconnection: false});
	t.after(() => socket.disconnect());
	const [error] = await once(socket, 'connect_error');
	assert.equal(error.message, 'Unauthorized');
});

test('splits same-IP WebSockets across workers and replaces a failed worker', {timeout: 10000}, async t =>
{
	const port = await freePort();
	const url = 'http://' + host + ':' + port;
	const env = clusterEnv(port, redisPort, {jwtSecret: secret, redisHost: host});
	const primary = fork(join(__dirname, 'support', 'cluster-probe.js'), {env});
	t.after(() => stop(primary));
	const listening = on(primary, 'message', {signal: t.signal});
	async function nextWorker()
	{
		const {value: [id]} = await listening.next();
		return id;
	}

	const first = await nextWorker();
	const second = await nextWorker();
	assert.notEqual(first, second);

	// Only sequential connections on this port, so both workers are idle at each handoff.
	const sockets = [];
	for (let i = 0; i < 8; i++) {
		sockets.push(await connect(t, io4, url));
	}
	primary.send(first);
	const replacement = await nextWorker();
	assert.ok(replacement !== first && replacement !== second);
	const survivors = sockets.filter(socket => socket.connected);
	assert.equal(survivors.length, 4);
	t.diagnostic('After one of two workers exited: ' + survivors.length + '/' + sockets.length + ' connections stayed up');

	const fresh = await connect(t, io4, url);
	const legacy = await connect(t, io2, url);
	for (const socket of [...survivors, fresh, legacy]) {
		const listing = once(socket, 'roomsListing');
		socket.emit('getRooms');
		assert.deepEqual(await listing, [{rooms: []}]);
	}
});

test('rejects HTTP polling on the shared worker port', async () =>
{
	const response = await fetch(a + '/socket.io/?EIO=4&transport=polling', {signal: AbortSignal.timeout(2500)});
	assert.equal(response.status, 400);
});

for (const [version, client, useEngineId] of [['2.5', io2, true], ['4.8', io4, true], ['4.8', io4, false]]) {
	const idType = useEngineId ? 'Engine.IO' : 'Socket.IO';
	test('delivers across processes for client ' + version + ' using the ' + idType + ' ID', {timeout: 8000}, async t =>
	{
		const socket = await connect(t, client);
		const id = useEngineId ? socket.io.engine.id : socket.id;
		assert.deepEqual(await register(id, room + ',,other'), {rooms: [room, 'other']});
		assert.deepEqual(await action(socket, 'subscribe', room), {room, error: false});

		const messages = [];
		socket.on('defaultEvent', bag => messages.push(bag.id));
		for (const [server, id] of [[b, 'remote'], [a, 'local']]) {
			const bag = {id, handler: 'onStatusChange', namespace: 'engagement', payload: {data: id}};
			const received = once(socket, 'defaultEvent');
			assert.deepEqual(await post(server, 'emit', {room, bag}), {status: 200, msg: {status: 'ok'}});
			assert.deepEqual(await received, [bag]);
		}
		assert.deepEqual(messages, ['remote', 'local']);
	});
}

test('delivers the same room event to legacy mobile and current web clients concurrently', {timeout: 8000}, async t =>
{
	const [mobile, web] = await Promise.all([connect(t, io2), connect(t, io4)]);
	await Promise.all([register(mobile.io.engine.id, [room]), register(web.id, [room])]);

	const joined = once(mobile, 'defaultEvent');
	mobile.emit('subscribe', room);
	const ack = await web.timeout(5000).emitWithAck('subscribe', room);
	assert.deepEqual(ack, {room, error: false});
	assert.equal((await joined)[0].message, 'joined room ' + room);

	const onMobile = once(mobile, 'defaultEvent');
	const onWeb = once(web, 'defaultEvent');
	const bag = {id: 'shared', handler: 'updated', payload: {id: 'one'}};
	await post(b, 'emit', {room, bag});
	assert.deepEqual(await onMobile, [bag]);
	assert.deepEqual(await onWeb, [bag]);
});

test('logs each publication at the source and each send on the recipient worker', {timeout: 8000}, async t =>
{
	const lines = [];
	const metrics = createMetrics('test', {write: line => lines.push(line)});
	const pub = createClient({socket: {host, port: redisPort}});
	const sub = pub.duplicate();
	const http = require('node:http').createServer();
	const io = new Server(http, {allowEIO3: true, transports: ['websocket']});
	t.after(async () =>
	{
		await io.close();
		await Promise.all([sub.close(), pub.close()]);
	});
	await Promise.all([pub.connect(), sub.connect()]);
	io.adapter(createAdapter(pub, sub));
	const worker = withMetrics(createTattler(io, pub), io, metrics);
	http.listen(0, host);
	await once(http, 'listening');
	const url = 'http://' + host + ':' + http.address().port;
	const clients = await Promise.all([connect(t, io2, url), connect(t, io4, url)]);
	for (const socket of clients) {
		await register(socket.id, [room]);
		assert.equal((await action(socket, 'subscribe', room)).error, false);
	}

	const bag = {handler: 'console.log', message: 'private data'};
	worker.emit(root, 'empty', 'notice', bag);
	const local = clients.map(socket => once(socket, 'notice'));
	worker.emit(root, room, 'notice', bag);
	await Promise.all(local);
	const remote = clients.map(socket => once(socket, 'defaultEvent'));
	await post(b, 'emit', {room, bag});
	await Promise.all(remote);
	const closed = [...io.of('/').sockets.values()].map(socket => once(socket, 'disconnect'));
	clients.forEach(socket => socket.disconnect());
	await Promise.all(closed);

	const bytes = Buffer.byteLength(JSON.stringify(bag));
	const events = lines.map(JSON.parse).filter(row => row.Type !== 'connections.active');
	assert.deepEqual(events.map(row => row.Type), [
		'connection.open', 'connection.open', 'message.in', 'message.in',
		'message.out', 'message.out', 'message.out', 'message.out',
		'connection.close', 'connection.close'
	]);
	assert.deepEqual(events.slice(0, 2).map(row => row.EngineIO).sort(), [3, 4]);
	for (const event of events.filter(row => row.Type.startsWith('message.'))) {
		assert.equal(event.PayloadBytes, bytes);
	}
	assert.ok(!lines.join('').includes('private data'));
});

test('orders room operations and stops delivery after unsubscribe', {timeout: 6000}, async t =>
{
	const socket = await connect(t, io4);
	await register(socket.id, [room, 'other']);
	const listing = once(socket, 'roomsListing');
	socket.emit('subscribe', room);
	socket.emit('subscribe', room);
	socket.emit('subscribe', 'other');
	socket.emit('getRooms');
	assert.deepEqual(await listing, [{rooms: [room, 'other']}]);

	const left = once(socket, 'unsubscribe');
	socket.emit('unsubscribe', room);
	assert.equal((await left)[0].error, false);
	assert.equal((await action(socket, 'unsubscribe', room)).error, true);
	const updated = once(socket, 'roomsListing');
	socket.emit('getRooms');
	assert.deepEqual(await updated, [{rooms: ['other']}]);

	const received = once(socket, 'notice');
	for (const target of [room, 'other']) {
		await post(b, 'emit', {room: target, event: 'notice', bag: {handler: 'update', room: target}});
	}
	assert.equal((await received)[0].room, 'other');
});

test('binds grants to a socket and replaces them on the next sync', {timeout: 6000}, async t =>
{
	const first = await connect(t, io4);
	const second = await connect(t, io4);
	await register(first.id, [room]);
	await register(second.id, ['other']);
	assert.equal((await action(second, 'subscribe', room)).error, true);
	assert.equal((await action(first, 'subscribe', 'other')).error, true);
	await register(first.id, ['other']);
	assert.equal((await action(first, 'subscribe', room)).error, true);
	assert.equal((await action(first, 'subscribe', 'other')).error, false);
});

test('rejects invalid requests even if there are no subscribers', async () =>
{
	for (const route of ['rooms', 'emit']) {
		assert.equal((await post(a, route, {secret: 'wrong'}, 403)).status, 403);
	}
	const response = await fetch(a + '/tattler/emit', {signal: AbortSignal.timeout(2500)});
	assert.equal(response.status, 403);
	assert.equal((await response.json()).status, 403);
	assert.equal((await post(a, 'rooms', {rooms: [room]}, 400)).status, 400);
	for (const bag of [null, {}, 'invalid']) {
		assert.equal((await post(a, 'emit', {room: 'empty', bag}, 400)).status, 400);
	}
});

test('does not accept form submissions to the JSON API', async () =>
{
	const response = await fetch(a + '/tattler/rooms', {
		method: 'POST',
		body: new URLSearchParams({secret, root, rooms: room, 'client[socketId]': 'id', 'client[sessionId]': 'user'}),
		signal: AbortSignal.timeout(2500)
	});
	assert.equal(response.status, 403);
	assert.equal((await response.json()).status, 403);
});

test('accepts a WebSocket JWT in the Authorization header', {timeout: 3000}, async t =>
{
	const socket = io4(a, {
		transports: ['websocket'],
		extraHeaders: {Authorization: 'Bearer ' + token()},
		reconnection: false
	});
	t.after(() => socket.disconnect());
	await once(socket, 'connect');
	assert.equal(socket.connected, true);
});

for (const [reason, query] of [
	['missing', {}],
	['malformed', {token: 'invalid'}],
	['expired', {token: token(secret, -60)}],
	['incorrectly signed', {token: token('wrong')}]
]) {
	test('rejects WebSocket connections with ' + reason + ' JWTs', {timeout: 3000}, async t =>
	{
		const socket = io4(a, {transports: ['websocket'], query, reconnection: false});
		t.after(() => socket.disconnect());
		const [error] = await once(socket, 'connect_error');
		assert.equal(error.message, 'Unauthorized');
		assert.equal(socket.connected, false);
	});
}

test('stops accepting messages during a Redis outage and resumes delivery after reconnect', {timeout: 12000}, async t =>
{
	const socket = await connect(t, io4);
	await register(socket.id, [room]);
	assert.equal((await action(socket, 'subscribe', room)).error, false);
	const bag = {handler: 'onStatusChange', id: 'recovered'};

	await stop(redis);
	await waitForStatus(b, 503);
	assert.equal((await post(b, 'emit', {room, bag}, 503)).status, 503);
	assert.equal((await post(b, 'rooms', {rooms: [room]}, 503)).status, 503);

	redis = await startRedis();
	await Promise.all([waitForStatus(a, 200), waitForStatus(b, 200)]);
	const received = once(socket, 'defaultEvent');
	await post(b, 'emit', {room, bag});
	assert.deepEqual(await received, [bag]);
});
