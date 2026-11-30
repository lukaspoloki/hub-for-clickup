// electron-builder configuration.
//
// Signing: uses a "Developer ID Application" certificate from your keychain when one exists
// (override with CSC_NAME). Without one it falls back to ad-hoc signing, which runs on this
// Mac only. Notarization runs when APPLE_KEYCHAIN_PROFILE (recommended) or
// APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID are set. See README.md.
'use strict';

const { execSync } = require('child_process');

function hasDeveloperId() {
  if (process.env.CSC_NAME || process.env.CSC_LINK) return true;
  if (process.platform !== 'darwin') return false;
  try {
    return execSync('security find-identity -v -p codesigning', { encoding: 'utf8' }).includes('Developer ID Application');
  } catch {
    return false;
  }
}

function hasInstallerId() {
  if (process.platform !== 'darwin') return false;
  try {
    return execSync('security find-identity -v', { encoding: 'utf8' }).includes('Developer ID Installer');
  } catch {
    return false;
  }
}

const signed = hasDeveloperId();
const winSigned = !!(process.env.AZURE_SIGNING_ENDPOINT && process.env.AZURE_SIGNING_ACCOUNT
  && process.env.AZURE_SIGNING_PROFILE && process.env.AZURE_SIGNING_PUBLISHER);
const installerSigned = hasInstallerId();
const canNotarize = signed && !!(process.env.APPLE_KEYCHAIN_PROFILE
  || (process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID)
  || (process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER));

if (!signed) console.warn('\n  No Developer ID Application certificate found: building an ad-hoc signed app for this Mac only.\n');
else if (!canNotarize) console.warn('\n  Signing with Developer ID but NOT notarizing (no notarization credentials in the environment).\n');

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'pl.rocksoft.hubforclickup',
  productName: 'Hub for ClickUp',
  copyright: `Copyright © ${new Date().getFullYear()} Lukasz Polok`,
  directories: { output: 'dist', buildResources: 'build' },
  files: ['src/**/*', 'package.json', '!**/*.map', '!**/.DS_Store'],
  asar: true,

  // Hardening: the packaged app cannot be turned into a generic Node runtime, loads code only
  // from its own integrity-checked asar, and encrypts cookies at rest.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },

  mac: {
    category: 'public.app-category.productivity',
    icon: 'build/icon.icns',
    target: [
      { target: 'pkg', arch: ['universal'] }, // installer wizard
      { target: 'dmg', arch: ['universal'] }, // drag-to-Applications
      { target: 'zip', arch: ['universal'] }, // zip is what the auto-updater downloads
    ],
    identity: signed ? undefined : '-',
    hardenedRuntime: signed, // ad-hoc builds can't use it without weakening library validation
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize: canNotarize,
    minimumSystemVersion: '12.0',
    extendInfo: {
      NSMicrophoneUsageDescription: 'ClickUp uses the microphone for Clips, voice messages and calls.',
      NSCameraUsageDescription: 'ClickUp uses the camera for Clips and calls.',
      NSScreenCaptureUsageDescription: 'ClickUp uses screen recording for Clips.',
    },
  },
  // macOS Installer wizard. Signed with a "Developer ID Installer" certificate when present.
  pkg: {
    identity: installerSigned ? undefined : null,
    scripts: 'pkg-scripts', // relative to build/
    installLocation: '/Applications',
    allowAnywhere: false,
    allowCurrentUserHome: false,
    allowRootDirectory: true,
    isRelocatable: false, // always install to /Applications, even if a copy exists elsewhere
    isVersionChecked: true,
    overwriteAction: 'upgrade',
    welcome: 'build/installer/welcome.html',
    conclusion: 'build/installer/conclusion.html',
    background: { file: 'build/installer/background.png', alignment: 'bottomleft', scaling: 'none' },
  },
  dmg: {
    sign: signed,
    title: '${productName} ${version}',
    contents: [
      { x: 150, y: 190, type: 'file' },
      { x: 390, y: 190, type: 'link', path: '/Applications' },
    ],
    window: { width: 540, height: 380 },
  },

  win: {
    icon: 'build/icon.png',
    target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
    // Azure Artifact Signing via jsign (scripts/sign-win.js); a no-op until configured.
    // publisherName must equal the validated organization name: the auto-updater refuses
    // updates whose signature names a different publisher.
    signtoolOptions: {
      sign: './scripts/sign-win.js',
      signingHashAlgorithms: ['sha256'],
      ...(winSigned ? { publisherName: [process.env.AZURE_SIGNING_PUBLISHER] } : {}),
    },
  },
  // Windows installer wizard: welcome, install location, progress, finish.
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    runAfterFinish: true,
    shortcutName: 'Hub for ClickUp',
  },
  linux: { icon: 'build/icon.png', category: 'Office', target: ['AppImage'] },

  // Auto-updates come from GitHub Releases of this repository (must be public, or users would
  // need a token). Create the repo, then `npm run release` uploads a draft release to publish.
  publish: { provider: 'github', owner: 'lukaspoloki', repo: 'hub-for-clickup', releaseType: 'draft' },
};
