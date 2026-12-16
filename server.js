'use strict';

const cluster = require('node:cluster');

if (cluster.isPrimary) {
	require('./lib/tattler/master');
} else {
	require('./lib/tattler/instance');
}
