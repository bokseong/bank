import {test} from 'node:test';
import assert from 'node:assert/strict';
import {operatorConfig,patchBody} from '../../scripts/accounts/identity-platform.mjs';

test('audit mode, email privacy and no SMS configuration is idempotent', () => {
  const settings = patchBody(operatorConfig({}));
  assert.equal(settings.recaptchaConfig.emailPasswordEnforcementState,'AUDIT');
  assert.equal(settings.emailPrivacyConfig.enableImprovedEmailPrivacy,true);
  assert.equal(settings.mfa,undefined);
  assert.deepEqual(settings.smsRegionConfig.allowlistOnly.allowedRegions,[]);
  assert.deepEqual(operatorConfig(settings),{});
});

test('disable phone sign-in, SMS second factor and every SMS destination without reducing existing protection', () => {
  const existing = {state:'ENABLED',totpProviderConfig:{adjacentIntervals:0}};
  const changes = operatorConfig({
    recaptchaConfig:{emailPasswordEnforcementState:'ENFORCE'},
    signIn:{phoneNumber:{enabled:true}}, smsRegionConfig:{allowByDefault:{}},
    emailPrivacyConfig:{enableImprovedEmailPrivacy:true},
    mfa:{enabledProviders:['PHONE_SMS'],providerConfigs:[existing]}
  });
  assert.deepEqual(changes,{'signIn.phoneNumber.enabled':false,'mfa.enabledProviders':[],
    smsRegionConfig:{allowlistOnly:{allowedRegions:[]}}});
  assert.deepEqual(patchBody(changes).signIn,{phoneNumber:{enabled:false}});
  assert.deepEqual(patchBody(operatorConfig({recaptchaConfig:{phoneEnforcementState:'ENFORCE'}})).recaptchaConfig,
    {emailPasswordEnforcementState:'AUDIT'});
});
