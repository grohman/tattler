'use strict';

const {hostname} = require('node:os');

function createMetrics(environment, {write = console.log, mode} = {})
{
	if (mode === 'off') {
		return null;
	}

	const worker = hostname() + ':' + process.pid;
	const sizes = new WeakMap();

	// All recipients of one broadcast share the same bag on this worker.
	function payloadBytes(bag)
	{
		if (!sizes.has(bag)) {
			sizes.set(bag, Buffer.byteLength(JSON.stringify(bag)));
		}
		return sizes.get(bag);
	}

	function event(type, fields)
	{
		try {
			const timestamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
			write(JSON.stringify({Type: type, Timestamp: timestamp, Environment: environment, ...fields}));
		} catch {
			// A broken log stream must not turn an accepted publication into a retry.
		}
	}

	return {
		received(bag) {
			event('message.in', {PayloadBytes: payloadBytes(bag)});
		},
		sent(bag) {
			event('message.out', {PayloadBytes: payloadBytes(bag)});
		},
		opened(protocol) {
			event('connection.open', {EngineIO: protocol});
		},
		closed() {
			event('connection.close');
		},
		active(count) {
			event('connections.active', {Worker: worker, Count: count});
		}
	};
}

module.exports = {createMetrics};
