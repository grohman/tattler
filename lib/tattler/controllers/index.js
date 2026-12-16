'use strict';

function isName(value)
{
	return typeof value === 'string' && value.trim().length > 0;
}

module.exports = function controllers(tattler)
{
	async function postRooms(req, res)
	{
		const {client, root, rooms} = req.body;
		const names = typeof rooms === 'string' ? rooms.split(',') : rooms;

		if (!isName(client?.socketId) || !isName(client?.sessionId) || !isName(root) ||
			!Array.isArray(names) || !names.every(name => name === '' || isName(name))) {
			return res.status(400).json({status: 400, msg: 'Invalid room registration'});
		}

		const allowed = names.filter(Boolean);
		try {
			await tattler.register(client, root, allowed);
		} catch (error) {
			console.error('Tattler registration failed', error.message);
			return res.status(503).json({status: 503, msg: 'Registration unavailable'});
		}
		res.json({rooms: allowed});
	}

	function emit(req, res)
	{
		const respond = (status, msg) => {
			res.status(status);
			return req.method === 'GET' ? res.jsonp({status, msg}) : res.json({status, msg});
		};
		const {root, room = 'broadcast', event = 'defaultEvent', bag} = req.method === 'POST' ? req.body : req.query;
		if (!isName(root) || !isName(room) || !isName(event) || !isName(bag?.handler)) {
			return respond(400, 'Invalid event or message');
		}

		try {
			tattler.emit(root, room, event, bag);
		} catch (error) {
			console.error('Tattler emit failed', error.message);
			return respond(500, 'Emit failed');
		}
		respond(200, {status: 'ok'});
	}

	return {postRooms, emit};
};
