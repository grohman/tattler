var cluster = require('node:cluster');
var net = require('node:net');
var conf = require('config');
var num_processes = 1;

if (process.env.NODE_CLUSTERED > 0) {
	num_processes = conf.app.workers || require('node:os').availableParallelism();
}

var workers = [];

var onWorkerExit = function (id, code, signal)
{
	console.log(new Date().toString(), 'respawning worker', id, 'after', signal, 'with', code);
	workers[id] = null;
	spawn(id);
};

var spawn = function (i) 
{
	'use strict';

	workers[i] = cluster.fork();
	workers[i].once('exit', onWorkerExit.bind(this, i));
};

for (var i = 0; i < num_processes; i++) 
{
	spawn(i);
}

var worker_index = function (ip, len) 
{
	'use strict';

	var s = '';
	for (var i = 0, _len = ip.length; i < _len; i++) 
	{
		if (!isNaN(ip[i])) {
			s += ip[i];
		}
	}

	return Number(s) % len;
};

/** @namespace conf.app */
module.exports = net.createServer({pauseOnConnect: true}, function (connection) {
	'use strict';

	var worker = workers[worker_index(connection.remoteAddress, num_processes)];
	if (!worker || !worker.isConnected()) {
		connection.destroy();
		return;
	}
	worker.send('sticky-session:connection', connection, error => {
		if (error) {
			connection.destroy();
		}
	});
}).listen(Number(conf.app.port), conf.app.host);
