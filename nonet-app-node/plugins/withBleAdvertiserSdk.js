const { withProjectBuildGradle } = require("@expo/config-plugins");

// react-native-ble-advertiser asks for Android SDK 28, which current build tools
// reject. This builds that one library with a newer SDK, leaving its code alone.
const FIX = `subprojects { project ->
  if (project.name == "react-native-ble-advertiser") {
    project.afterEvaluate {
      project.android.compileSdkVersion 36
    }
  }
}

`;

module.exports = function withBleAdvertiserSdk(config) {
  return withProjectBuildGradle(config, (config) => {
    const gradle = config.modResults;
    if (!gradle.contents.includes("allprojects {")) {
      throw new Error("withBleAdvertiserSdk: android/build.gradle has an unexpected layout");
    }
    if (!gradle.contents.includes(FIX)) {
      // Must come before the plugins at the end of the file start evaluating projects.
      gradle.contents = gradle.contents.replace("allprojects {", FIX + "allprojects {");
    }
    return config;
  });
};
