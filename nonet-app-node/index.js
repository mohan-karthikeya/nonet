import './polyfills';

// EXPO_PUBLIC_MESH_TEST=1 builds the two-phone Bluetooth test instead of the main app.
if (process.env.EXPO_PUBLIC_MESH_TEST === '1') {
  const { registerRootComponent } = require('expo');
  registerRootComponent(require('./mesh-test/MeshTestApp').default);
} else {
  require('expo-router/entry');
}
