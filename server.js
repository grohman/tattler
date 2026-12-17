'use strict';

const cluster = require('node:cluster');
const {existsSync} = require('node:fs');
const {join} = require('node:path');

if (cluster.isPrimary) {
	const envFile = join(__dirname, '.env');
	if (!process.env.NODE_CONFIG_DIR && existsSync(envFile)) {
		process.loadEnvFile(envFile);
	}
	require('./lib/tattler/master');
} else {
	require('./lib/tattler/instance');
}
