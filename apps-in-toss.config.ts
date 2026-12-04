import { defineConfig } from '@apps-in-toss/web-framework/config';

export default defineConfig({
  appName: 'global-ai-call',
  brand: {
    displayName: '글로벌AI전화예약',
    primaryColor: '#3182F6',
    icon: '',
  },
  web: {
    host: 'localhost',
    port: 5173,
    commands: {
      dev: 'vite',
      build: 'vite build',
    },
  },
  permissions: [],
});