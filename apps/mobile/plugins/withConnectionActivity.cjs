"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { IOSConfig, withDangerousMod, withXcodeProject } = require("expo/config-plugins");
// The full expo-widgets plugin shares layouts through App Groups. A Personal Team
// can sign a native ActivityKit extension with only the Xcode target builder.
const {
  default: withTarget,
} = require("expo-widgets/plugin/build/ios/xcode/withTargetXcodeProject");

module.exports = function withConnectionActivity(config) {
  const targetName = "ExpoWidgetsTarget";
  const root = path.resolve(__dirname, "../modules/t3-background-connection");
  const intent = path.join(root, "widget/ConnectionActivityIntent.swift");
  const sources = [
    intent,
    path.join(root, "ios/ConnectionAttributes.swift"),
    path.join(root, "widget/ConnectionWidget.swift"),
  ];
  config = withDangerousMod(config, [
    "ios",
    (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, targetName);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(root, "widget/Info.plist"), path.join(dir, "Info.plist"));
      return cfg;
    },
  ]);
  config = withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const target = project.pbxTargetByName(targetName);
    const list = project.pbxXCConfigurationList()[target.buildConfigurationList];
    for (const ref of list.buildConfigurations) {
      const settings = project.pbxXCBuildConfigurationSection()[ref.value].buildSettings;
      delete settings.CODE_SIGN_ENTITLEMENTS;
      settings.SKIP_INSTALL = "YES";
      settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS = '"$(inherited) CONNECTION_WIDGET"';
      settings.INFOPLIST_KEY_CFBundleDisplayName = '"T3 Code"';
      if (project.pbxXCBuildConfigurationSection()[ref.value].name === "Release") {
        settings.SWIFT_OPTIMIZATION_LEVEL = '"-O"';
      }
    }
    // A LiveActivityIntent is executed in the app process. Both targets must export its metadata.
    IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
      project,
      groupName: cfg.modRequest.projectName,
      filepath: path.relative(cfg.modRequest.platformProjectRoot, intent),
    });
    return cfg;
  });
  return withTarget(config, {
    targetName,
    bundleIdentifier: config.ios.bundleIdentifier + ".connection",
    deploymentTarget: "18.0",
    getFileUris: () => sources,
  });
};
