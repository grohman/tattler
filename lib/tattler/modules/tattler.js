'use strict';

const REGISTRATION_TTL = 30;
const ROOM_NOTICE = Symbol('room notice');

function registrationKey(id)
{
	return 'tattler:registrations:' + id;
}

function roomKey(root, room)
{
	return '/' + root + '/' + room;
}

module.exports = function createTattler(io, redis)
{
	async function register({socketId, sessionId}, root, rooms)
	{
		// PHP supplies the complete grant for this socket, including its default rooms.
		await redis.set(registrationKey(socketId), JSON.stringify({sessionId, root, rooms}), {
			expiration: {type: 'EX', value: REGISTRATION_TTL}
		});
	}

	function emit(root, room, event, bag)
	{
		// The room may have subscribers only on a different worker.
		io.to(roomKey(root, room)).emit(event, bag);
	}

	io.on('connection', socket =>
	{
		// Older frontends send the Engine.IO ID even when it differs from the Socket.IO ID.
		const ids = [...new Set([socket.id, socket.conn.id])];
		const keys = ids.map(registrationKey);
		const joined = new Map();
		let userRoom;
		let pending = Promise.resolve();

		async function subscribe(room)
		{
			if (!redis.isReady || typeof room !== 'string') {
				return {room, error: true, message: 'Subscription unavailable'};
			}
			const values = await redis.mGet(keys);
			const grant = JSON.parse(values.find(Boolean) ?? null);
			if (!socket.connected || !grant || !grant.rooms.includes(room)) {
				return {room, error: true, message: 'Room not authorized'};
			}

			const user = roomKey(grant.root, 'user_' + grant.sessionId);
			if (userRoom && userRoom !== user) {
				return {room, error: true, message: 'Session changed'};
			}

			const target = roomKey(grant.root, room);
			await socket.join([user, target]);
			userRoom = user;
			joined.set(room, target);
			socket.emit('defaultEvent', {[ROOM_NOTICE]: true, handler: 'console.log', message: 'joined room ' + room});
			return {room, error: false};
		}

		async function unsubscribe(room)
		{
			const target = joined.get(room);
			if (!target) {
				return {room, error: true, message: 'Room not joined'};
			}

			await socket.leave(target);
			joined.delete(room);
			return {room, error: false, message: 'Left ' + room};
		}

		// Preserve packet order across the asynchronous Redis lookup in subscribe.
		function onRoomEvent(event, action)
		{
			socket.on(event, (room, ack) =>
			{
				pending = pending.then(async () =>
				{
					if (!socket.connected) {
						return;
					}

					let result;
					try {
						result = await action(room);
					} catch (error) {
						console.error('Tattler ' + event + ' failed', error.message);
						result = {room, error: true, message: 'Room operation failed'};
					}
					if (event === 'unsubscribe') {
						socket.emit(event, result);
					}
					if (typeof ack === 'function') {
						ack(result);
					}
				});
			});
		}

		onRoomEvent('subscribe', subscribe);
		onRoomEvent('unsubscribe', unsubscribe);
		socket.on('getRooms', () =>
		{
			pending = pending.then(() => socket.emit('roomsListing', {rooms: [...joined.keys()]}));
		});
	});

	return {register, emit};
};

// The legacy join notice also has a handler. Its symbol stays local to this process.
module.exports.isApplicationMessage = bag => Boolean(bag?.handler && !bag[ROOM_NOTICE]);
