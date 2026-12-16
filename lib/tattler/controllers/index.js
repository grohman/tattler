var exports      = module.exports;
var tattlerModel = require('../modules/tattler');

var tattler = function ()
{
	'use strict';
	
	try
	{
		return tattlerModel();
	} catch (e)
	{
		return e;
	}
};

function isValidSecret(secret)
{
	'use strict';
	
	var conf = require('config');
	return secret === conf.jwt.token;
}

async function emit(query, callback)
{
	'use strict';
	
	var result = {
		status: 200,
		msg:    null
	};
	
	var root = query.root;
	
	var event = query.event || 'defaultEvent';
	
	if (typeof query.room === 'undefined')
	{
		query.room = 'broadcast';
	}
	
	const instance = await tattler();

	if (instance.roomExists(root, query.room))
	{
		/** @namespace query.bag */
		if (typeof query.bag !== 'object') 
		{
			result.status = 400;
			result.msg = 'query bag is not an object';
		}
		else 
		{
			if (typeof query.bag.handler === 'undefined') {
				result.status = 400;
				result.msg = 'handler at queryBag not defined';
			}
		}

		if (result.status === 200) 
		{
			try 
			{
				instance.io.sockets.in('/' + root + '/' + query.room).emit(event, query.bag);
				result.msg = {status: 'ok'};
			}
			catch (e) 
			{
				console.error(e.message);
				
				result.status = 500;
				result.msg = e.message;
			}
		} else {
			console.error(result, query);
		}
	}

	if (typeof callback === 'function')
	{
		callback(result);
	}
	
	return result;
}


exports.postEmit = function (req, res)
{
	'use strict';
	
	
	if (!isValidSecret(req.body.secret))
	{
		return res.status(403);
	}
	
	// curl -v --header "Content-Type: application/json" -X POST -d '{"root":"RvQTnn6hFikrspy7HEUS", "secret": "this_is_not_my_secret_token", "room":"broadcast", "bag": {"handler":"console.log", "namespace":"global", "message":"Ahoy"} }' http://tattler.app/tattler/emit
	emit(req.body, function (result)
	{
		res.status(result.status).send(result);
	});
};

exports.getEmit = function (req, res)
{
	'use strict';
	
	if (!isValidSecret(req.body.secret))
	{
		return res.status(403);
	}
	
	// $.ajax({url:'http://tattler.app/tattler/emit', type: "GET", data: {"root":"RvQTnn6hFikrspy7HEUS", "secret": "this_is_not_my_secret_token", "room":"broadcast", "bag": {"handler":"console.log", "namespace":"global", "message":"Ahoy"} }, dataType: 'jsonp' });
	emit(req.query, function (result)
	{
		res.status(result.status).send(req.query.callback + '(' + JSON.stringify(result) + ')');
	});
};

exports.postRooms = async function (req, res)
{
	'use strict';
	
	if (!isValidSecret(req.body.secret))
	{
		return res.status(403);
	}
	
	// make clients and rooms
	var query = req.body;
	
	var t = await tattler();
	
	/** @namespace query.client */
	t.makeClient(query.client.socketId, query.client.sessionId);
	
	var rooms = t.makeRooms(query.root, query.rooms, query.client.sessionId);
	
	res.send({rooms: rooms});
};