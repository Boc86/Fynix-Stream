import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

const PROJ_ROOT = path.dirname(fileURLToPath(import.meta.url));
const APP_ICON = path.join(PROJ_ROOT, 'build', 'icon.png');
const APP_DESCRIPTION =
  'Fynix Stream — self-hosted media hub: MDBList tracking, Vyla playback, Live TV and YouTube.';

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    // Ship the vendored Vyla server (with node_modules) OUTSIDE the asar — it's a plain
    // Node app run via ELECTRON_RUN_AS_NODE. Staged clean (no data/, no .env) by
    // scripts/prepare-vyla.mjs so no dev keys/secrets ever ship.
    // electron-packager copies the path into resources/<basename> → resources/vyla-api-source
    extraResource: ['.vyla-stage/vyla-api-source'],
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({}),
    new MakerZIP({}, ['darwin']),
    new MakerRpm({
      options: {
        icon: APP_ICON,
        categories: ['Video'],
        productDescription: APP_DESCRIPTION,
      },
    }),
    new MakerDeb({
      options: {
        icon: APP_ICON,
        categories: ['Video'],
        productDescription: APP_DESCRIPTION,
      },
    }),
  ],
  plugins: [
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.ts',
          config: 'vite.main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mts',
        },
      ],
    }),
    // Fuses are used to enable/disable certain Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      // RunAsNode MUST stay true: the Vyla child process is spawned as
      // `process.execPath server.js` with ELECTRON_RUN_AS_NODE=1 (plan Risk 8).
      [FuseV1Options.RunAsNode]: true,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
