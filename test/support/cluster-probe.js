'use strict';

const cluster = require('node:cluster');

if (cluster.isPrimary) {
	cluster.on('listening', worker => process.send(worker.id));
	process.on('message', id => cluster.workers[id].process.kill());
}

require('../../server');
