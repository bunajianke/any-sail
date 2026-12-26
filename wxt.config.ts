import { defineConfig, type WxtViteConfig } from 'wxt';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  srcDir: 'src',
  outDir: '.output',
  vite: () => ({
    plugins: [react(), tailwindcss()] as NonNullable<WxtViteConfig['plugins']>,
  }),
  manifest: {
    default_locale: 'en',
    name: '__MSG_extName__',
    short_name: 'AnySail',
    description: '__MSG_extDescription__',
    version: '0.4.0',
    permissions: [
      'sidePanel',
      'tabs',
      'tabGroups',
      'activeTab',
      'scripting',
      'storage',
      'alarms',
      'notifications',
    ],
    optional_permissions: ['debugger'],
    host_permissions: ['<all_urls>'],
    action: {
      default_title: 'Open AnySail (Alt+Shift+S)',
    },
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Alt+Shift+S',
          mac: 'Alt+Shift+S',
        },
        description: 'Open AnySail Side Panel',
      },
    },
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
  },
});
