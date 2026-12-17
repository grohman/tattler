'use strict';

const cluster = require('node:cluster');
const {availableParallelism} = require('node:os');
const conf = require('./config');

const workerCount = process.env.NODE_CLUSTERED > 0 ? conf.app.workers || availableParallelism() : 1;

cluster.schedulingPolicy = cluster.SCHED_RR;
cluster.on('exit', (worker, code, signal) =>
{
	if (!worker.exitedAfterDisconnect) {
		console.error('Replacing worker', worker.id, 'after exit', signal || code);
		cluster.fork();
	}
});

for (let i = 0; i < workerCount; i++) {
	cluster.fork();
}
