import type { CapacitorConfig } from '@capacitor/cli';

// NOTE: appId is immutable after first Play Store publish. Change it to a
// reverse-domain you control BEFORE publishing (placeholder: app.openscan).
const config: CapacitorConfig = {
  appId: 'app.openscan',
  appName: 'OpenScan',
  webDir: 'dist',
  backgroundColor: '#000000',
  server: {
    // Keep the defaults explicit: https://localhost is the secure-context
    // origin the WebView camera (getUserMedia) requires.
    hostname: 'localhost',
    androidScheme: 'https',
  },
};

export default config;
