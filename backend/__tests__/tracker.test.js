/**
 * Dan & Dor Tracker, Phase 1: device keys, reading a board's report, the
 * report endpoint, and admin-only management.
 */
process.env.TRACKER_ENABLED = 'true';
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), http: jest.fn() }));
jest.mock('../utils/androidAgent', () => ({ config: { BACKEND_URL: 'https://dandorsolar.site' } }));
let mockUser;
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => { req.user = mockUser; next(); },
  authorize: () => (req, res, next) => next(),
}));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const S = require('../tracker/service');
const { Tracker, Point, Audit, Alert, TSettings } = require('../tracker/models');
const SETTINGS = { free_months_new: 0, grace_days: 3, power_low_v: 9, sms_per_day: 10, plans: [{ months: 1, price: 30 }] };

const app = express();
app.use(express.json());
app.use('/api/tracker', require('../tracker/routes'));

const NOW = Date.now();
const sec = (ms) => Math.floor(ms / 1000);

describe('reading points', () => {
  test('bad positions and times are skipped, the rest sorted', () => {
    const { points, skipped } = S.cleanPoints([
      [sec(NOW - 20000), 5.3012345, -2.0012345, 31.24, 90, 8, 1.1],
      [sec(NOW - 40000), 5.3, -2.0, 0, 0, 7, 1.4],
      [sec(NOW), 0, 0, 0, 0, 0, 0], // no fix
      [sec(NOW), 95, 1, 0, 0, 0, 0], // impossible
      [sec(NOW + 3600e3), 5.31, -2.0, 0, 0, 0, 0], // future
      [sec(NOW - 30 * 86400e3), 5.31, -2.0, 0, 0, 0, 0], // too old
      'junk',
    ], { now: NOW });
    expect(points.map((p) => p.lat)).toEqual([5.3, 5.301235]);
    expect(points[1]).toMatchObject({ spd: 31.2, crs: 90, sat: 8, hdop: 1.1 });
    expect(skipped).toBe(5);
  });

  test('standing still: points within 5 m and a minute are dropped; repeats too', () => {
    const t0 = sec(NOW - 300000);
    const { points, skipped } = S.cleanPoints([
      [t0, 5.3, -2.0], [t0, 5.3, -2.0], [t0 + 10, 5.30001, -2.0], [t0 + 90, 5.30001, -2.0], [t0 + 100, 5.301, -2.0],
    ], { now: NOW });
    expect(points.map((p) => +p.t / 1000)).toEqual([t0, t0 + 90, t0 + 100]);
    expect(skipped).toBe(2);
  });

  test('points older than what the server already has are ignored', () => {
    const prev = { t: new Date(NOW - 60000), lat: 5.3, lng: -2 };
    const { points } = S.cleanPoints([[sec(NOW - 120000), 5.4, -2], [sec(NOW - 30000), 5.4, -2]], { now: NOW, prev });
    expect(points).toHaveLength(1);
  });

  test('health numbers (millivolts become volts)', () => {
    expect(S.cleanHealth({ v: '1.0', q: 18, b: 4012, x: 12.61, s: 9, u: 99, n: 3 }))
      .toEqual({ fw: '1.0', signal: 18, module_v: 4.01, ext_v: 12.61, gps_sats: 9, uptime_s: 99, queued: 3 });
  });

  test('keys: only the hash is compared, wrong keys fail', () => {
    const k = S.newKey();
    expect(k).toMatch(/^ddt_[A-Za-z0-9_-]{32}$/);
    expect(S.keyMatches(k, S.hashKey(k))).toBe(true);
    expect(S.keyMatches(`${k}x`, S.hashKey(k))).toBe(false);
  });

  test('config.h has the ID, key and host', () => {
    const c = S.configFile({ trackerId: 'DDT0007', key: 'ddt_abc', host: 'https://dandorsolar.site/' });
    expect(c).toContain('#define TRACKER_ID   "DDT0007"');
    expect(c).toContain('#define DEVICE_KEY   "ddt_abc"');
    expect(c).toContain('#define SERVER_HOST  "dandorsolar.site"');
  });
});

describe('POST /device/report', () => {
  const key = S.newKey();
  let doc; let inserted; let update;
  beforeEach(() => {
    jest.restoreAllMocks();
    doc = {
      _id: new mongoose.Types.ObjectId(), tracker_id: 'DDT0001', status: 'active', key_hash: S.hashKey(key),
      send_every_s: 60, sample_every_s: 10, last: {},
    };
    inserted = []; update = null;
    jest.spyOn(Tracker, 'findOne').mockReturnValue({ select: async () => doc });
    jest.spyOn(Tracker, 'updateOne').mockImplementation(async (q, u) => { update = u; return {}; });
    jest.spyOn(Point, 'insertMany').mockImplementation(async (list) => { inserted.push(...list); return list; });
    jest.spyOn(TSettings, 'get').mockResolvedValue(SETTINGS);
  });
  const send = (body, k = key) => request(app).post('/api/tracker/device/report')
    .set('X-Tracker-Id', 'ddt0001').set('Authorization', `Bearer ${k}`).send(body);

  test('saves points, updates the last position and health, answers with settings', async () => {
    const r = await send({ v: '1.0', q: 17, b: 4.05, s: 8, p: [[sec(NOW - 30000), 5.3, -2.0, 0, 0, 7, 1.2], [sec(NOW - 5000), 5.31, -2.01, 40, 180, 8, 0.9]] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: 1, n: 2, se: 60, ss: 10 });
    expect(inserted).toHaveLength(2);
    expect(update.$set.last).toMatchObject({ lat: 5.31, lng: -2.01, speed_kmh: 40 });
    expect(update.$set['device.signal']).toBe(17);
    expect(update.$inc).toEqual({ reports: 1, points_total: 2 });
  });

  test('a report with no fix still marks the board as seen', async () => {
    const r = await send({ v: '1.0', s: 2, p: [] });
    expect(r.body).toMatchObject({ ok: 1, n: 0 });
    expect(update.$set.last_seen_at).toBeInstanceOf(Date);
    expect(update.$set.last).toBeUndefined();
  });

  test('resent points (already saved) do not fail the report', async () => {
    Point.insertMany.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000, writeErrors: [{}], result: { insertedCount: 1 } }));
    const r = await send({ p: [[sec(NOW - 30000), 5.3, -2.0], [sec(NOW - 5000), 5.31, -2.01]] });
    expect(r.body).toMatchObject({ ok: 1, n: 1 });
  });

  test('wrong key: refused and noted on the tracker', async () => {
    const r = await send({ p: [] }, 'ddt_wrong');
    expect(r.status).toBe(401);
    expect(update.$set.last_refused.reason).toMatch(/Wrong device key/);
    expect(inserted).toHaveLength(0);
  });

  test('switched off: refused', async () => {
    doc.status = 'disabled';
    const r = await send({ p: [] });
    expect(r.status).toBe(403);
  });

  test('no key / unknown tracker', async () => {
    expect((await request(app).post('/api/tracker/device/report').send({})).status).toBe(401);
    Tracker.findOne.mockReturnValue({ select: async () => null });
    expect((await send({})).status).toBe(401);
  });
});

describe('admin', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    mockUser = { _id: new mongoose.Types.ObjectId(), role: 'admin' };
    jest.spyOn(Audit, 'create').mockResolvedValue({});
    jest.spyOn(TSettings, 'get').mockResolvedValue(SETTINGS);
    jest.spyOn(Alert, 'deleteMany').mockResolvedValue({});
  });

  test('staff and collectors cannot manage trackers', async () => {
    for (const role of ['staff', 'collector', 'customer']) {
      mockUser = { _id: new mongoose.Types.ObjectId(), role };
      expect((await request(app).get('/api/tracker/trackers')).status).toBe(403);
    }
  });

  test('add: gives the next Tracker ID and a key shown once (only its hash saved)', async () => {
    jest.spyOn(Tracker, 'find').mockReturnValue({ select: () => ({ lean: async () => [{ tracker_id: 'DDT0001' }, { tracker_id: 'DDT0009' }] }) });
    let saved;
    jest.spyOn(Tracker.prototype, 'save').mockImplementation(async function () { saved = this; return this; });
    const r = await request(app).post('/api/tracker/trackers')
      .send({ label: 'Kofi bike', vehicle: { type: 'motorbike', plate: 'm-24-ws 1234' }, owner: { name: 'Kofi', phone: '0244123456' } });
    expect(r.status).toBe(201);
    expect(r.body.data.tracker.tracker_id).toBe('DDT0010');
    expect(r.body.data.tracker.owner.phone).toBe('0244123456');
    expect(r.body.data.tracker.key_hash).toBeUndefined();
    expect(r.body.data.config_h).toContain(r.body.data.device_key);
    expect(saved.key_hash).toBe(S.hashKey(r.body.data.device_key));
    expect(saved.vehicle.plate).toBe('M-24-WS 1234');
  });

  test('delete needs DELETE typed', async () => {
    const t = { _id: new mongoose.Types.ObjectId(), tracker_id: 'DDT0003' };
    jest.spyOn(Tracker, 'findById').mockResolvedValue(t);
    const del = jest.spyOn(Point, 'deleteMany').mockResolvedValue({ deletedCount: 40 });
    jest.spyOn(Tracker, 'deleteOne').mockResolvedValue({});
    let r = await request(app).delete(`/api/tracker/trackers/${t._id}`).send({});
    expect(r.status).toBe(409);
    expect(del).not.toHaveBeenCalled();
    r = await request(app).delete(`/api/tracker/trackers/${t._id}`).send({ confirm: 'delete' });
    expect(r.body.message).toMatch(/40 route points/);
  });

  test('module off: everything 404 except status', async () => {
    process.env.TRACKER_ENABLED = 'false';
    expect((await request(app).get('/api/tracker/trackers')).status).toBe(404);
    expect((await request(app).post('/api/tracker/device/report').send({})).status).toBe(404);
    const st = await request(app).get('/api/tracker/status');
    expect(st.body.data.enabled).toBe(false);
    process.env.TRACKER_ENABLED = 'true';
  });
});
