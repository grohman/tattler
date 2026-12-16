'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {hostname} = require('node:os');
const {createMetrics} = require('../lib/tattler/metrics');
const withMetrics = require('../lib/tattler/with-metrics');

function socketServer()
{
	const io = new EventEmitter();
	io.httpServer = new EventEmitter();
	const sockets = new Map();
	io.of = name =>
	{
		assert.equal(name, '/');
		return {sockets};
	};
	return io;
}

test('leaves the service and socket listeners untouched when disabled', () =>
{
	const io = socketServer();
	const service = {};
	assert.equal(withMetrics(service, io, createMetrics('local', {mode: 'off'})), service);
	assert.equal(io.listenerCount('connection'), 0);
	assert.equal(io.httpServer.listenerCount('close'), 0);
});

test('logs each validated input once and preserves the service result and errors', t =>
{
	const lines = [];
	const metrics = createMetrics('test', {write: line => lines.push(line)});
	const failure = new Error('publish failed');
	const service = {
		register() {},
		emit(root, room, event, bag) {
			if (room === 'invalid') {
				throw failure;
			}
			return [root, room, event, bag];
		}
	};
	const io = socketServer();
	t.after(() => io.httpServer.emit('close'));
	const decorated = withMetrics(service, io, metrics);
	const bag = {handler: 'update'};
	assert.equal(decorated.register, service.register);
	assert.deepEqual(decorated.emit('root', 'room', 'event', bag), ['root', 'room', 'event', bag]);
	assert.throws(() => decorated.emit('root', 'invalid', 'event', bag), failure);
	assert.deepEqual(lines.map(line => JSON.parse(line).Type), ['message.in', 'message.in']);
});

test('samples the local namespace at each minute boundary including idle minutes and stops on close', t =>
{
	const midnight = Date.UTC(2026, 0, 2);
	t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: midnight - 500});
	const lines = [];
	const io = socketServer();
	const sockets = io.of('/').sockets;
	withMetrics({}, io, createMetrics('us', {write: line => lines.push(line)}));
	t.mock.timers.tick(499);
	assert.deepEqual(lines, []);

	sockets.set('first', {});
	sockets.set('second', {});
	t.mock.timers.tick(1);
	sockets.delete('first');
	t.mock.timers.tick(60_000);
	sockets.clear();
	t.mock.timers.tick(60_000);
	io.httpServer.emit('close');
	t.mock.timers.tick(60_000);

	assert.deepEqual(lines.map(JSON.parse), [2, 1, 0].map((Count, minute) => ({
		Type: 'connections.active',
		Timestamp: '2026-01-02 00:0' + minute + ':00',
		Environment: 'us',
		Worker: hostname() + ':' + process.pid,
		Count
	})));
});

test('logs UTF-8 JSON bytes once per input and per recipient without message data', t =>
{
	t.mock.timers.enable({apis: ['Date'], now: Date.UTC(2026, 11, 16, 15, 24, 3, 987)});
	const lines = [];
	const metrics = createMetrics('test', {write: line => lines.push(line)});
	const bag = {handler: 'private', payload: 'Привет 🌍'};
	const bytes = Buffer.byteLength(JSON.stringify(bag));
	metrics.received(bag);
	metrics.sent(bag);
	metrics.sent(bag);
	assert.deepEqual(lines.map(JSON.parse), ['message.in', 'message.out', 'message.out'].map(Type => ({
		Type, Timestamp: '2026-12-16 15:24:03', Environment: 'test', PayloadBytes: bytes
	})));
});

test('a broken log stream does not interrupt publishing', t =>
{
	const io = socketServer();
	t.after(() => io.httpServer.emit('close'));
	const metrics = createMetrics('test', {write() { throw new Error('stream closed'); }});
	const service = withMetrics({emit: () => true}, io, metrics);
	assert.equal(service.emit('app', 'room', 'notice', {handler: 'update'}), true);
});
