'use strict';

const {Router} = require('express');
const controllers = require('./controllers');

module.exports = function createRouter(tattler, secret, isReady)
{
	const router = Router();
	const {postRooms, emit} = controllers(tattler);

	router.use((req, res, next) =>
	{
		if (!secret || req.body?.secret !== secret) {
			return res.status(403).json({status: 403, msg: 'Forbidden'});
		}
		if (!isReady()) {
			return res.status(503).json({status: 503, msg: 'Tattler unavailable'});
		}
		next();
	});

	router.post('/rooms', postRooms);
	router.get('/emit', emit);
	router.post('/emit', emit);
	return router;
};
