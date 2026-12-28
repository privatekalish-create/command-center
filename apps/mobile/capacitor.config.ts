import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.commandcenter.mobile',
  appName: 'Command Center',
  webDir: '../web/dist',
  backgroundColor: '#090a0d',
  server: {
    androidScheme: 'https',
  },
  android: {
    backgroundColor: '#090a0d',
    allowMixedContent: false,
  },
  plugins: {
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#090a0d',
      overlaysWebView: false,
    },
    SplashScreen: {
      backgroundColor: '#090a0d',
      showSpinner: false,
    },
  },
};

export default config;
