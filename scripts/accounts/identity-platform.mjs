// Manual Identity Platform configuration. No writes without --apply.
// Rollout: enable Identity Platform and verify the service agent, authorized
// domains and registered Android package before requesting reCAPTCHA AUDIT.
// Use --plan first. --apply updates the project, including blocking SMS.
// Check for existing SMS-only users before applying. No changes to App Check.
// The runtime secret OPERATOR_TOTP_KEY is a stable base64-encoded 32-byte key.
// Keep it in Secret Manager. Changing it without re-encrypting the enrolled
// factors prevents verification. Never commit it or print it in logs.
// Deploy rules, both codebases (including the sign-in hook), web and APK.
// Sign in again before enabling the switch under 관리 > 운영 설정.
// operatorSessions.until limits a verified session to 24h. Configure retention
// separately. Expiration blocks access even if a document is still present.
// Use a field mask so unrelated providers, SMTP configuration and API keys are untouched.
import { GoogleAuth } from 'google-auth-library';
import { pathToFileURL } from 'node:url';

export function operatorConfig(current) {
  const patch = {};
  const captcha = current.recaptchaConfig || {};
  const mfa = current.mfa || {};
  if (current.emailPrivacyConfig?.enableImprovedEmailPrivacy !== true)
    patch['emailPrivacyConfig.enableImprovedEmailPrivacy'] = true;
  if (!['AUDIT','ENFORCE'].includes(captcha.emailPasswordEnforcementState)) {
    patch['recaptchaConfig.emailPasswordEnforcementState'] = 'AUDIT';
    if (!captcha.managedRules?.length && (!captcha.phoneEnforcementState || captcha.phoneEnforcementState === 'OFF'))
      patch['recaptchaConfig.managedRules'] = [{endScore:0.5,action:'BLOCK'}];
  }
  if (current.signIn?.phoneNumber?.enabled)
    patch['signIn.phoneNumber.enabled'] = false;
  if (mfa.enabledProviders?.includes('PHONE_SMS'))
    patch['mfa.enabledProviders'] = mfa.enabledProviders.filter(p=>p !== 'PHONE_SMS');
  const regions = current.smsRegionConfig?.allowlistOnly;
  if (!regions || regions.allowedRegions?.length)
    patch.smsRegionConfig = {allowlistOnly:{allowedRegions:[]}};

  // App-managed TOTP is role-based and switchable. Leave native TOTP providers alone.
  return patch;
}

export function patchBody(changes) {
  const body = {};
  for (const [path,value] of Object.entries(changes)) {
    const keys = path.split('.');
    const field = keys.pop();
    const group = keys.reduce((node,key)=>node[key] ??= {},body);
    group[field] = value;
  }
  return body;
}

async function main() {
  const [projectId, action, ...extra] = process.argv.slice(2);
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId || '') || extra.length ||
      !['--plan','--apply'].includes(action) || process.env.FIREBASE_AUTH_EMULATOR_HOST)
    throw Error('Usage: node scripts/accounts/identity-platform.mjs PROJECT_ID --plan|--apply');
  const auth = new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});
  const client = await auth.getClient();
  const url = 'https://identitytoolkit.googleapis.com/admin/v2/projects/'+projectId+'/config';
  const plan = async () => operatorConfig((await client.request({url})).data);
  const changes = await plan();
  const updateMask = Object.keys(changes).join(',');
  console.log(projectId, action, JSON.stringify(changes));
  if (!updateMask || action !== '--apply') return;
  await client.request({url, method:'PATCH', params:{updateMask}, data:patchBody(changes)});
  if (Object.keys(await plan()).length) throw Error('Identity Platform settings did not converge.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.code || 'Configuration failed. Check project, Identity Platform and IAM.');
    process.exitCode = 1;
  });
}
