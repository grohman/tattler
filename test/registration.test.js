'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const createTattler = require('../lib/tattler/modules/tattler');
const controllers = require('../lib/tattler/controllers');

test('returns rooms only after Redis commits the complete expiring grant', async () =>
{
	const write = Promise.withResolvers();
	const calls = [];
	const redis = {
		set(...args) {
			calls.push(args);
			return write.promise;
		}
	};
	const {postRooms} = controllers(createTattler(new EventEmitter(), redis));
	const client = {sessionId: 'user', socketId: 'socket'};
	const responses = [];
	const request = postRooms({body: {client, root: 'app', rooms: 'a,b'}}, {
		json: body => responses.push(body)
	});

	await new Promise(resolve => setImmediate(resolve));
	assert.equal(calls.length, 1);
	const [key, value, options] = calls[0];
	assert.equal(key, 'tattler:registrations:socket');
	assert.deepEqual(JSON.parse(value), {root: 'app', sessionId: 'user', rooms: ['a', 'b']});
	assert.deepEqual(options, {expiration: {type: 'EX', value: 30}});
	assert.deepEqual(responses, []);
	write.resolve('OK');
	await request;
	assert.deepEqual(responses, [{rooms: ['a', 'b']}]);
});
