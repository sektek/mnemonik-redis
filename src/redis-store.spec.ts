import { randomUUID } from 'crypto';

import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { Redis } from 'ioredis';

import { RedisStore } from './redis-store.js';

use(chaiAsPromised);

const host = process.env.REDIS_HOST || 'localhost';
const port = process.env.REDIS_PORT ? parseInt(process.env.REDIS_PORT) : 6379;

describe('RedisStore', function () {
  let redis: Redis;
  let store: RedisStore<string, string>;
  let prefix: string;

  before(function () {
    redis = new Redis({ host, port });
    prefix = `test:${randomUUID()}:`;
  });

  after(async function () {
    await redis.quit();
  });

  beforeEach(function () {
    store = new RedisStore<string, string>({ redis, prefix });
  });

  afterEach(async function () {
    await store.clear();
  });

  it('should set a key within Redis', async function () {
    await store.set('key1', 'value1');
    const value = await redis.get(`${prefix}key1`);
    expect(value).to.equal('"value1"');
  });

  it('should get a key from Redis', async function () {
    await redis.set(`${prefix}key1`, '"value1"');
    const value = await store.get('key1');
    expect(value).to.equal('value1');
  });

  it('should return undefined for non-existent keys', async function () {
    const value = await store.get('nonexistent');
    expect(value).to.be.undefined;
  });

  it('should conditionally create, replace, and delete a value', async function () {
    expect(await store.compareAndSet('key', undefined, 'first')).to.be.true;
    expect(await store.compareAndSet('key', undefined, 'second')).to.be.false;
    expect(await store.compareAndSet('key', 'first', 'second')).to.be.true;
    expect(await store.compareAndSet('key', 'first', undefined)).to.be.false;
    expect(await store.compareAndSet('key', 'second', undefined)).to.be.true;
    expect(await store.get('key')).to.be.undefined;
  });

  it('should allow only one client to replace the same expected value', async function () {
    const peer = redis.duplicate();
    const peerStore = new RedisStore<string>({ redis: peer, prefix });
    try {
      await store.set('key', 'initial');
      const [first, second] = await Promise.all([
        store.compareAndSet('key', 'initial', 'first'),
        peerStore.compareAndSet('key', 'initial', 'second'),
      ]);
      expect(first).to.equal(!second);
      expect(await peerStore.get('key')).to.equal(first ? 'first' : 'second');
    } finally {
      await peer.quit();
    }
  });

  it('should distinguish missing values from an empty serialized value', async function () {
    const customStore = new RedisStore<string>({
      redis,
      prefix,
      valueSerializer: String,
    });
    expect(await customStore.compareAndSet('key', undefined, '')).to.be.true;
    expect(await customStore.compareAndSet('key', undefined, 'value')).to.be
      .false;
    expect(await customStore.compareAndSet('key', '', 'value')).to.be.true;
    expect(await redis.get(`${prefix}key`)).to.equal('value');
  });

  it('should delete a key', async function () {
    await store.set('key1', 'value1');
    const deleted = await store.delete('key1');
    expect(deleted).to.be.true;
    const value = await store.get('key1');
    expect(value).to.be.undefined;
  });

  it('should return false when deleting a non-existent key', async function () {
    const deleted = await store.delete('nonexistent');
    expect(deleted).to.be.false;
  });

  it('should check existence of a key', async function () {
    await store.set('key1', 'value1');
    const exists = await store.has('key1');
    expect(exists).to.be.true;
  });

  it('should return false for non-existent keys in has()', async function () {
    const exists = await store.has('nonexistent');
    expect(exists).to.be.false;
  });

  it('should clear all keys with the specified prefix', async function () {
    await store.set('key1', 'value1');
    await store.set('key2', 'value2');
    await store.clear();
    const exists1 = await store.has('key1');
    const exists2 = await store.has('key2');
    expect(exists1).to.be.false;
    expect(exists2).to.be.false;
  });

  it('should serialize and deserialize values correctly', async function () {
    const obj = { a: 1, b: 'test', c: true };
    await store.set('objKey', JSON.stringify(obj));
    const value = await store.get('objKey');
    expect(value).to.equal(JSON.stringify(obj));
  });

  it('should allow custom key serialization', async function () {
    const customStore = new RedisStore<string, { id: string }>({
      redis,
      prefix,
      keySerializer: (key: { id: string }) => key.id,
    });

    await customStore.set({ id: 'customKey' }, 'customValue');
    const value = await customStore.get({ id: 'customKey' });
    expect(value).to.equal('customValue');
  });

  it('should allow custom value serialization/deserialization', async function () {
    const customStore = new RedisStore<number>({
      redis,
      prefix,
      valueSerializer: String,
      valueDeserializer: Number,
    });

    await customStore.set('numKey', 42);
    const value = await customStore.get('numKey');
    expect(value).to.equal(42);
  });

  it('should allow custom key serialization/deserialization', async function () {
    const customStore = new RedisStore<string, { id: number }>({
      redis,
      prefix,
      keySerializer: (key: { id: number }) => String(key.id),
      keyDeserializer: (key: string) => ({ id: Number(key) }),
    });

    await customStore.set({ id: 7 }, 'lucky');
    const value = await customStore.get({ id: 7 });
    expect(value).to.equal('lucky');
  });

  it('should yield keys from keys() without the prefix', async function () {
    await store.set('a', 'value-a');
    await store.set('b', 'value-b');

    const keys: string[] = [];
    for await (const key of store.keys()) {
      keys.push(key);
    }

    expect(keys).to.have.members(['a', 'b']);
  });

  it('should round-trip keys from keys() through get()', async function () {
    await store.set('a', 'value-a');
    await store.set('b', 'value-b');

    const values: Array<string | undefined> = [];
    for await (const key of store.keys()) {
      values.push(await store.get(key));
    }

    expect(values).to.have.members(['value-a', 'value-b']);
  });

  it('should round-trip custom serialized keys from keys()', async function () {
    const customStore = new RedisStore<string, { id: number }>({
      redis,
      prefix: `${prefix}custom:`,
      keySerializer: (key: { id: number }) => String(key.id),
      keyDeserializer: (key: string) => ({ id: Number(key) }),
    });
    await customStore.set({ id: 7 }, 'lucky');

    const values: Array<string | undefined> = [];
    for await (const key of customStore.keys()) {
      expect(key).to.deep.equal({ id: 7 });
      values.push(await customStore.get(key));
    }

    expect(values).to.deep.equal(['lucky']);
  });
});
