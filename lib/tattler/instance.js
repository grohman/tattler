'use strict';

const http = require('node:http');
const express = require('express');
const {Server} = require('socket.io');
const {createAdapter} = require('@socket.io/redis-adapter');
const {createClient} = require('@redis/client');
const jwt = require('jsonwebtoken');
const conf = require('config');
const createTattler = require('./modules/tattler');
const createRouter = require('./index');
const {createMetrics} = require('./metrics');
const withMetrics = require('./with-metrics');

const app = express();
const server = http.createServer(app);
const pub = createClient({socket: {host: conf.redis.host, port: Number(conf.redis.port)}});
const sub = pub.duplicate();
const metrics = createMetrics(process.env.TATTLER_METRICS_ENV || process.env.NODE_ENV || 'default', {
	mode: process.env.TATTLER_METRICS
});

function isReady()
{
	return pub.isReady && sub.isReady;
}

const io = new Server(server, {
	allowEIO3: true,
	transports: ['websocket'],
	cors: {origin: '*'},
	allowRequest: (req, done) => done(null, isReady())
});
io.use((socket, next) =>
{
	const {headers, query} = socket.handshake;
	const token = query.token || /^Bearer (\S+)$/i.exec(headers.authorization)?.[1];

	try {
		jwt.verify(token, conf.jwt.token, {algorithms: ['HS256']});
	} catch {
		return next(new Error('Unauthorized'));
	}
	next();
});

app.disable('x-powered-by');
// Legacy GET /tattler/emit passes nested bag fields in the query string.
app.set('query parser', 'extended');
const tattler = withMetrics(createTattler(io, pub), io, metrics);
app.use('/tattler', express.json(), createRouter(tattler, conf.jwt.token, isReady));
app.get('/ready', (req, res) => res.sendStatus(isReady() ? 200 : 503));
app.get('/', (req, res) => res.send('OK'));

async function initialize()
{
	pub.on('error', error => console.error('Redis publisher', error.message));
	sub.on('error', error => console.error('Redis subscriber', error.message));
	await Promise.all([pub.connect(), sub.connect()]);
	io.adapter(createAdapter(pub, sub));
	// The adapter queues its subscriptions synchronously. Wait for Redis to process them.
	await sub.ping();
	server.listen(Number(conf.app.port), conf.app.host);
}

initialize().catch(error =>
{
	console.error('Tattler initialization failed', error.message);
	process.exit(1);
});
