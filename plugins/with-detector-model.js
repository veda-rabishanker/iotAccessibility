// Expo config plugin: put the live obstacle detector (YOLOE-26n, ONNX) inside the iOS app.
//
// Model weights are never committed (computer-vision/detector/weights/ is gitignored). At
// `npx expo prebuild` / `npx expo run:ios` this copies the exported model and its prompt
// list from that folder into the generated Xcode project as bundle resources. If they are
// missing, it only prints a warning: the app then reports "model not in this build" and the
// session keeps using the laptop's warnings.
//
// The depth model (depth_phone.onnx, Depth Anything V2 Small) is optional: copied when it is
// there; without it the phone warns from the detector alone.
//
// Create the files first (see computer-vision/tools/export_models.py and export_depth.py):
//   cd computer-vision && tools/.venv-export/bin/python tools/export_models.py --only walk
//   cd computer-vision && tools/.venv-export/bin/python tools/export_depth.py
// Re-run prebuild after every re-export so the app gets the new copy.
const fs = require('fs');
const path = require('path');
const { IOSConfig, withXcodeProject } = require('expo/config-plugins');

const DEFAULT_SOURCE = 'computer-vision/detector/weights';
const FILES = ['yoloe26n_walk.onnx', 'yoloe26n_walk.json'];
const OPTIONAL = ['depth_phone.onnx'];

const withDetectorModel = (config, props = {}) =>
  withXcodeProject(config, (cfg) => {
    const projectRoot = cfg.modRequest.projectRoot;
    const sourceDir = path.resolve(projectRoot, props.sourceDir ?? DEFAULT_SOURCE);
    const missing = FILES.filter((name) => !fs.existsSync(path.join(sourceDir, name)));
    if (missing.length > 0) {
      console.warn(
        `[with-detector-model] ${missing.join(', ')} not found in ${sourceDir}; ` +
          'the app will use the laptop for live warnings. Export the model, then prebuild again.',
      );
      return cfg;
    }
    const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
    const targetDir = path.join(cfg.modRequest.platformProjectRoot, projectName);
    fs.mkdirSync(targetDir, { recursive: true });
    const optional = OPTIONAL.filter((name) => fs.existsSync(path.join(sourceDir, name)));
    if (optional.length < OPTIONAL.length) {
      console.warn('[with-detector-model] depth_phone.onnx not found; the phone will warn without depth. Run tools/export_depth.py, then prebuild again.');
    }
    for (const name of [...FILES, ...optional]) {
      fs.copyFileSync(path.join(sourceDir, name), path.join(targetDir, name));
      const filepath = `${projectName}/${name}`;
      if (!cfg.modResults.hasFile(filepath)) {
        cfg.modResults = IOSConfig.XcodeUtils.addResourceFileToGroup({
          filepath,
          groupName: projectName,
          isBuildFile: true,
          project: cfg.modResults,
        });
      }
    }
    return cfg;
  });

module.exports = withDetectorModel;
