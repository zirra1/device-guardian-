import { test } from "node:test";
import assert from "node:assert/strict";
import { launchAgentPlist, systemdUnit, windowsLauncher, windowsRegisterScript } from "../src/service.js";

const paths = { node: "/Applications/My Tools/node", script: "/Users/me/100% sure/dg-agent.js", logFile: "/tmp/a&b.log" };

test("LaunchAgent escapes paths for XML", () => {
  const plist = launchAgentPlist(paths);
  assert.match(plist, /<string>\/Applications\/My Tools\/node<\/string>/);
  assert.match(plist, /a&amp;b\.log/);
  assert.match(plist, /<key>SuccessfulExit<\/key><false\/>/);
});

test("systemd unit quotes paths and escapes %", () => {
  assert.match(systemdUnit(paths), /^ExecStart="\/Applications\/My Tools\/node" "\/Users\/me\/100%% sure\/dg-agent.js" run$/m);
});

test("Windows scripts quote paths for PowerShell", () => {
  const launcher = windowsLauncher({ node: "C:\\Program Files\\nodejs\\node.exe", script: "C:\\Users\\O'Brien\\dg-agent.js" });
  assert.match(launcher, /& 'C:\\Program Files\\nodejs\\node\.exe' 'C:\\Users\\O''Brien\\dg-agent\.js' run/);
  assert.match(windowsRegisterScript({ launcher: "C:\\Users\\O'Brien\\run-agent.ps1" }), /'C:\\Users\\O''Brien\\run-agent\.ps1'/);
});
