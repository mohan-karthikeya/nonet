// Gives the mesh test build its own name and ID, so it installs beside the main app.
module.exports = ({ config }) =>
  process.env.EXPO_PUBLIC_MESH_TEST === '1'
    ? { ...config, name: 'Mesh Test', android: { ...config.android, package: 'com.nonet.meshtest' } }
    : config;
