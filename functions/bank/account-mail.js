import { createHash } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret, defineString } from 'firebase-functions/params';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { info, warn } from 'firebase-functions/logger';

const loopsKey = defineSecret('LOOPS_API_KEY');
const zohoToken = defineSecret('ZOHO_MAIL_TOKEN');
const verifyTemplate = defineString('LOOPS_VERIFY_TEMPLATE_ID', {default:'cmxs8onz402gs0k0iwn66aqx4'});
const resetTemplate = defineString('LOOPS_RESET_TEMPLATE_ID', {default:'cmxujt7vb0hz90kzpxxr1iam2'});
const sender = defineString('ZOHO_AUTH_FROM', {default:'verification.auth@bank.bshs.r-e.kr'});

export function accountActionLink(kind, firebaseLink) {
  const source = new URL(firebaseLink).searchParams;
  const mode = source.get('mode');
  const code = source.get('oobCode');
  if (!code || !mode || ({verify:'verifyEmail', reset:'resetPassword'})[kind] !== mode) {
    throw new Error('unexpected_email_action');
  }
  // Fragments keep the one-time code out of GitHub Pages requests.
  const page = new URL('https://bokseong.github.io/bank/account-action.html');
  page.hash = new URLSearchParams({mode, oobCode:code}).toString();
  return page.href;
}

export async function deliverMail({kind, email, link, template, loops, zoho, from}, send = fetch) {
  const post = (url, authorization, payload) => send(url, {
    method: 'POST', headers: {Authorization: authorization, 'Content-Type': 'application/json'},
    body: JSON.stringify(payload), signal: AbortSignal.timeout(8000), redirect: 'error'
  });
  const linkVariables = {[kind === 'verify' ? 'verificationLink' : 'resetLink']: link};
  let status = 'network';
  try {
    const response = await post('https://app.loops.so/api/v1/transactional', 'Bearer '+loops, {
      transactionalId: template, email, addToAudience: false, dataVariables: linkVariables
    });
    status = response.status;
    if (response.ok && (await response.json()).success === true) return 'loops';
  } catch { /* The same Firebase link can be safely delivered by either sender. */ }
  warn('auth_mail_loops_fallback', {kind,status});
  const response = await post('https://cpaas.zoho.com/v1.1/email/template','Zoho-enczapikey '+zoho.replace(/^Zoho-enczapikey\s+/i,''), {
    from:{address:from,name:'순천복성고 학생회'}, to:[{email_address:{address:email}}],
    template_alias: kind === 'verify' ? 'bokseong-email-verification' : 'bokseong-password-reset',
    merge_info: linkVariables,
    track_clicks:false, track_opens:false
  });
  if (!response.ok) throw new Error('mail_delivery_failed');
  return 'zoho';
}

// Reserve per recipient and mail type. Never read the network address.
async function reserve(kind, email) {
  const db = getFirestore();
  const ref = db.collection('authMailLimits').doc(createHash('sha256').update(kind+':'+email).digest('hex'));
  return db.runTransaction(async tx => {
    const prior = await tx.get(ref);
    const now = Date.now();
    if (prior.exists && prior.get('until') > now) return prior.get('until') - now;
    tx.set(ref, {until:now+60000,count:1});
    return 0;
  });
}

// This endpoint must also serve signed-out reset requests and unverified signups.
import {tryIncident} from './incidents.js';
export const sendAccountEmail = onCall({region:'asia-northeast3', enforceAppCheck:false,
  consumeAppCheckToken:true, maxInstances:6, secrets:[loopsKey,zohoToken]}, async req=>{
  if (req.app?.alreadyConsumed) throw new HttpsError('unauthenticated','다시 시도해 주세요.');
  const kind = req.data?.kind;
  if (kind !== 'verify' && kind !== 'reset') throw new HttpsError('invalid-argument','메일 종류를 확인하세요.');
  const auth = getAuth();
  let email;
  if (kind === 'verify') {
    if (!req.auth) throw new HttpsError('unauthenticated','다시 로그인해 주세요.');
    const user = await auth.getUser(req.auth.uid);
    if (user.disabled || !user.email) throw new HttpsError('failed-precondition','계정 상태를 확인하세요.');
    if (user.emailVerified) return {ok:true};
    email=user.email;
  } else {
    email=String(req.data?.email || '').trim();
    if (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError('invalid-argument','이메일 주소를 확인하세요.');
  }
  const retryAfterMs = await reserve(kind,email.toLowerCase());
  if (retryAfterMs) return kind === 'reset' ? {ok:true} : {ok:false,retryAfterMs};
  try {
    const firebaseLink = kind === 'verify' ? await auth.generateEmailVerificationLink(email) : await auth.generatePasswordResetLink(email);
    const link = accountActionLink(kind, firebaseLink);
    const provider = await deliverMail({kind,email,link,template:(kind==='verify'?verifyTemplate:resetTemplate).value(),
      loops:loopsKey.value(),zoho:zohoToken.value(),from:sender.value()});
    info('auth_mail_provider_accepted', {kind, provider});
  } catch (err) {
    if (kind === 'reset' && err.code === 'auth/user-not-found') return {ok:true};
    warn('auth_mail_delivery_failed',{kind});
    const ticket=await tryIncident('SEC-72','sendAccountEmail',{httpStatus:503});
    if (kind === 'verify') throw new HttpsError('unavailable','인증 메일 발송에 실패했습니다. 잠시 후 다시 시도해 주세요.',
      {bsCode:'SEC-72',...(ticket && {ticket})});
  }
  return {ok:true};
});
