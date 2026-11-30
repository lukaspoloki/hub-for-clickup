// electron-builder custom Windows signer: Azure Artifact Signing (formerly Trusted Signing)
// through jsign, so Windows builds can be signed from macOS or Linux.
//
// Enabled when these are set (see README → Windows code signing):
//   AZURE_SIGNING_ENDPOINT   e.g. https://weu.codesigning.azure.net
//   AZURE_SIGNING_ACCOUNT    Artifact Signing account name
//   AZURE_SIGNING_PROFILE    certificate profile name
// Access token: AZURE_SIGNING_TOKEN if set, otherwise taken from the Azure CLI login
// (az login as someone with the "Artifact Signing Certificate Profile Signer" role).
'use strict';

const { execFileSync } = require('child_process');

let cachedToken = null;

function accessToken() {
  if (process.env.AZURE_SIGNING_TOKEN) return process.env.AZURE_SIGNING_TOKEN;
  if (cachedToken) return cachedToken;
  const args = ['account', 'get-access-token', '--resource', 'https://codesigning.azure.net', '--query', 'accessToken', '-o', 'tsv'];
  if (process.env.AZURE_TENANT_ID) args.push('--tenant', process.env.AZURE_TENANT_ID);
  cachedToken = execFileSync('az', args, { encoding: 'utf8' }).trim();
  return cachedToken;
}

module.exports = async function sign(configuration) {
  const file = configuration.path;
  const { AZURE_SIGNING_ENDPOINT: endpoint, AZURE_SIGNING_ACCOUNT: account, AZURE_SIGNING_PROFILE: profile } = process.env;
  if (!endpoint || !account || !profile) {
    console.warn(`  • Windows signing skipped (Azure signing not configured): ${file}`);
    return;
  }
  execFileSync('jsign', [
    '--storetype', 'TRUSTEDSIGNING',
    '--keystore', endpoint.replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    '--storepass', 'env:HUB_JSIGN_TOKEN', // keeps the token off the command line
    '--alias', `${account}/${profile}`,
    '--alg', 'SHA-256',
    '--tsaurl', 'http://timestamp.acs.microsoft.com',
    '--tsmode', 'RFC3161',
    '--replace',
    file,
  ], { stdio: 'inherit', env: { ...process.env, HUB_JSIGN_TOKEN: accessToken() } });
};
