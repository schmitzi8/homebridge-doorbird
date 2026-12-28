/* Tests for the live view's FFmpeg process, with shell scripts in its place. */
"use strict";

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FfmpegProcess } from "../dist/doorbird-ffmpeg.js";
import { STREAM_START_TIMEOUT } from "../dist/settings.js";

function fakeFfmpeg(t, script) {
  const directory = mkdtempSync(join(tmpdir(), "doorbird-ffmpeg-"));
  const path = join(directory, "ffmpeg");

  t.after(() => rmSync(directory, { force: true, recursive: true }));
  writeFileSync(path, "#!/bin/sh\n" + script + "\n", { mode: 0o755 });

  return { directory, path };
}

// Start a live view with the script as FFmpeg, on a simulated clock. Resolves once HomeKit has its answer, i.e. FFmpeg has written something.
async function startStream(t, script) {
  const ended = [];
  let process;

  t.mock.timers.enable({ apis: [ "setTimeout" ] });

  const log = Object.assign(() => {}, { error: () => {}, info: () => {} });
  const delegate = {
    controller: { forceStopStreamingSession: (session) => ended.push("HomeKit " + session) },
    name: "Test",
    platform: { debug: () => {}, debugMode: false, log },
    retryStream: () => false,
    stopStream: (session) => {
      ended.push("plugin " + session);
      process.stop();
    },
    videoProcessor: fakeFfmpeg(t, script).path
  };

  await new Promise((resolve) => { process = new FfmpegProcess(delegate, "1", "-i pipe:0", "127.0.0.1", 0, resolve); });
  t.after(() => process.stop());

  return { child: process.process, ended };
}

test("A live view whose FFmpeg prints its banner and then hangs is ended", { timeout: 10000 }, async (t) => {
  const { child, ended } = await startStream(t, "echo 'ffmpeg version 8.0' >&2; exec sleep 30");
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve(signal)));

  t.mock.timers.tick(STREAM_START_TIMEOUT - 1);
  assert.deepEqual(ended, []);
  t.mock.timers.tick(1);
  assert.deepEqual(ended, [ "plugin 1", "HomeKit 1" ]);
  assert.equal(await exited, "SIGKILL");
});

test("A live view that has started is left alone, also when its first output line arrives in pieces", { timeout: 10000 }, async (t) => {
  const { child, ended } = await startStream(t, "echo 'ffmpeg version 8.0' >&2; sleep 0.1; printf 'Out' >&2; sleep 0.1; echo 'put #0, rtp' >&2; exec sleep 30");

  await new Promise((resolve) => {
    let output = "";

    child.stderr.on("data", (data) => {
      output += data;

      if(output.includes("put #0")) {
        setImmediate(resolve);
      }
    });
  });

  t.mock.timers.tick(STREAM_START_TIMEOUT * 2);
  assert.deepEqual(ended, []);
});

test("FFmpeg is asked for its codecs once, but again after a failure", async (t) => {
  const { directory, path } = fakeFfmpeg(t, "cd \"$(dirname \"$0\")\"; echo x >> calls; [ $(wc -l < calls) -gt 1 ] && echo libopus");
  const calls = () => readFileSync(join(directory, "calls"), "utf8").trim().split("\n").length;

  await assert.rejects(FfmpegProcess.codecEnabled(path, "libopus"));
  assert.equal(await FfmpegProcess.codecEnabled(path, "libopus"), true);
  assert.equal(await FfmpegProcess.codecEnabled(path, "libfdk_aac"), false);
  assert.equal(calls(), 2);
});
