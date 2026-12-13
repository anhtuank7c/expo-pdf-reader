// On Windows the native builds of Reanimated and Gesture Handler go over 260
// characters inside node_modules. Two things get them through, with nothing
// to change in the system (other than long paths, if they are not on yet):
//  - CMake works in a short folder: .cxx-bench at the root of the repository
//    (apart from the example's .cxx, whose folder names would collide);
//  - PDF_READER_NINJA, the path of a ninja 1.12 or later: the one of the
//    Android SDK (1.10) refuses long paths.
const { withProjectBuildGradle } = require('expo/config-plugins');

const MARK = '// withShortNativePaths (benchmark)';
const BLOCK = `${MARK}
if (System.getProperty('os.name').toLowerCase().contains('windows')) {
  def cxx = new File(rootDir, '../../.cxx-bench').canonicalPath
  def ninja = System.getenv('PDF_READER_NINJA')
  subprojects { p ->
    p.plugins.withId('com.android.base') {
      p.android.externalNativeBuild.cmake.buildStagingDirectory = new File(cxx, Integer.toHexString(p.name.hashCode()))
      if (ninja) p.android.defaultConfig.externalNativeBuild.cmake.arguments '-DCMAKE_MAKE_PROGRAM=' + new File(ninja).toURI().path.substring(1)
    }
  }
}

`;
// Before the React root plugin, which configures the projects at once.
const BEFORE = 'apply plugin: "expo-root-project"';

module.exports = function withShortNativePaths(config) {
  return withProjectBuildGradle(config, (c) => {
    const s = c.modResults.contents;
    if (!s.includes(MARK)) {
      if (!s.includes(BEFORE)) throw new Error('withShortNativePaths (benchmark): build.gradle changed');
      c.modResults.contents = s.split(BEFORE).join(BLOCK + BEFORE);
    }
    return c;
  });
};
