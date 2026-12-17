'use strict';

const config = require('config');
const redis = {
	host: process.env.REDIS_HOST ?? config.redis?.host,
	port: Number(config.redis?.port ?? 6379)
};
const jwtSecret = process.env.JWT_SECRET ?? config.jwt?.token;

if (typeof redis.host !== 'string' || !redis.host.trim()) {
	throw new Error('Tattler requires a non-empty REDIS_HOST or redis.host');
}
if (typeof jwtSecret !== 'string' || !jwtSecret.trim()) {
	throw new Error('Tattler requires a non-empty JWT_SECRET or jwt.token');
}

module.exports = {app: config.app, redis, jwtSecret};
