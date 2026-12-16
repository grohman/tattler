'use strict';

const {isApplicationMessage} = require('./modules/tattler');

const MINUTE = 60_000;

function sampleConnections(io, metrics)
{
	// Align workers to wall-clock minutes even when they start at different times.
	let timer;
	let next = (Math.floor(Date.now() / MINUTE) + 1) * MINUTE;
	function schedule()
	{
		const now = Date.now();
		if (now >= next) {
			metrics.active(io.of('/').sockets.size);
			next = (Math.floor(now / MINUTE) + 1) * MINUTE;
		}
		timer = setTimeout(schedule, next - now).unref();
	}

	schedule();
	io.httpServer.once('close', () => clearTimeout(timer));
}

module.exports = function withMetrics(tattler, io, metrics)
{
	if (!metrics) {
		return tattler;
	}

	sampleConnections(io, metrics);
	io.on('connection', socket =>
	{
		metrics.opened(socket.conn.protocol);
		socket.once('disconnect', metrics.closed);
		// This runs once per local recipient, even when another server published via Redis.
		socket.onAnyOutgoing((event, bag) =>
		{
			if (isApplicationMessage(bag)) {
				metrics.sent(bag);
			}
		});
	});

	return {
		...tattler,
		emit(root, room, event, bag) {
			metrics.received(bag);
			return tattler.emit(root, room, event, bag);
		}
	};
};
