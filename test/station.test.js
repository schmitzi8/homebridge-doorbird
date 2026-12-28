/* Tests for the station's and the streaming delegate's behavior around a shutdown and a stopped stream, without a Doorbird or FFmpeg. */
"use strict";

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import hap from "@homebridge/hap-nodejs";
import { DoorbirdStation } from "../dist/doorbird-station.js";
import { DoorbirdStreamingDelegate } from "../dist/doorbird-stream.js";

const log = Object.assign(() => {}, { debug: () => {}, error: () => {}, info: () => {}, warn: () => {} });

// A station that does not configure itself, so that each test can run the step it is about.
function newStation(t, { config = {}, ffmpegOptions } = {}) {
  t.mock.method(DoorbirdStation.prototype, "configureDoorbird", async () => true);

  const api = Object.assign(new EventEmitter(), { hap });
  const station = new DoorbirdStation({ api, config: {}, debug: () => {}, ffmpegOptions, isNight: () => false, log },
    { ip: "127.0.0.1:1", name: "Test", password: "secret", username: "user", ...config });

  return { shutdown: () => api.emit("shutdown"), station };
}

test("A shutdown while FFmpeg is being probed starts no buffer", async (t) => {
  let probed;
  const { shutdown, station } = newStation(t, { config: { options: [ "Video.Buffer.Always" ] }, ffmpegOptions: () => new Promise((resolve) => { probed = resolve; }) });
  const audio = t.mock.method(station.dbApi, "audioReceiveRequest", () => { throw new Error("The audio relay was started."); });
  const configured = station.configureLivestream();

  shutdown();
  probed({});
  assert.equal(await configured, false);
  assert.equal(station.livestream, null);
  assert.equal(audio.mock.callCount(), 0);
});

test("A shutdown ends a login that waits for its next attempt", { timeout: 2000 }, async (t) => {
  const { shutdown, station } = newStation(t);
  const attempts = t.mock.method(station.dbApi, "login", async () => false);
  const login = station.login();

  // Let the first attempt fail.
  await new Promise((resolve) => setImmediate(resolve));
  shutdown();
  assert.equal(await login, null);
  assert.equal(attempts.mock.callCount(), 1);
});

test("The night vision ends without a light in HomeKit, and a shutdown cancels the timers", async (t) => {
  t.mock.timers.enable({ apis: [ "setTimeout" ] });

  const { shutdown, station } = newStation(t);
  const updates = [];

  station.accessory = { getService: (service) => (service === hap.Service.MotionSensor) ?
    { getCharacteristic: () => ({ updateValue: (value) => updates.push(value) }) } : undefined };
  t.mock.method(station.dbApi, "lightOn", async () => true);

  assert.equal(await station.activateNightVision(), true);
  assert.equal(await station.activateNightVision(), false, "already on");
  t.mock.timers.tick(180000);
  assert.equal(await station.activateNightVision(), true, "off again after three minutes");

  station.motionEventHandler();
  shutdown();
  t.mock.timers.tick(180000);
  assert.deepEqual(updates, [ true ], "no update after the shutdown");
});

test("A stream that is stopped while the light goes on does not keep the light on", async (t) => {
  const { station } = newStation(t, { config: { nightVisionVideo: true } });
  const delegate = new DoorbirdStreamingDelegate(station);
  let lightIsOn;
  const lightRequested = new Promise((requested) => {
    station.activateNightVision = () => new Promise((resolve) => {
      lightIsOn = resolve;
      requested();
    });
  });
  const media = { port: 5000, srtpCryptoSuite: 0, srtp_key: Buffer.alloc(16), srtp_salt: Buffer.alloc(14) };
  const prepared = delegate.prepareStream({ audio: media, sessionID: "1", targetAddress: "127.0.0.1", video: media }, () => {});

  await lightRequested;
  delegate.stopStream("1");
  lightIsOn(true);
  await prepared;
  assert.equal(delegate.needNightVision, false);
});
