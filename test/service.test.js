"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { resolvePaths } = require("../src/config");
const {
  LEGACY_LAUNCH_AGENT_LABELS,
  launchAgentPlistPath,
  launchctlDomain,
  launchctlTarget,
  launchctlTargetForLabel,
  renderLaunchAgentPlist
} = require("../src/service");

test("launchctl helpers target the current user gui domain", () => {
  const paths = resolvePaths({ homeDir: "/tmp/zhiyun-service-home" });
  assert.equal(launchctlDomain(501), "gui/501");
  assert.equal(launchctlTarget(paths, 501), "gui/501/dev.zhuyun-cli.gateway");
});

test("renderLaunchAgentPlist wires the daemon command and logs", () => {
  const plist = renderLaunchAgentPlist({
    label: "dev.zhuyun-cli.gateway",
    cwd: "/tmp/zhuyun-cli",
    nodePath: "/usr/local/bin/node",
    gatewayScriptPath: "/tmp/zhuyun-cli/src/gateway.js",
    stdoutPath: "/tmp/zhiyun-home/.zhiyun-reverse/gateway.stdout.log",
    stderrPath: "/tmp/zhiyun-home/.zhiyun-reverse/gateway.stderr.log",
    appDir: "/tmp/zhiyun-home"
  });

  assert.match(plist, /<string>\/usr\/local\/bin\/node<\/string>/);
  assert.match(plist, /<string>\/tmp\/zhuyun-cli\/src\/gateway\.js<\/string>/);
  assert.match(plist, /<string>daemon<\/string>/);
  assert.match(plist, /<string>\/tmp\/zhiyun-home\/\.zhiyun-reverse\/gateway\.stdout\.log<\/string>/);
});

test("launchctl target helper can address legacy labels", () => {
  assert.equal(
    launchctlTargetForLabel("dev.rebers.zhiyun-reverse.gateway", 501),
    "gui/501/dev.rebers.zhiyun-reverse.gateway"
  );
});

test("legacy launch agent labels resolve to the expected plist path", () => {
  assert.deepEqual(LEGACY_LAUNCH_AGENT_LABELS, ["dev.rebers.zhiyun-reverse.gateway"]);
  assert.equal(
    launchAgentPlistPath("/Users/rebers/Library/LaunchAgents", LEGACY_LAUNCH_AGENT_LABELS[0]),
    "/Users/rebers/Library/LaunchAgents/dev.rebers.zhiyun-reverse.gateway.plist"
  );
});
