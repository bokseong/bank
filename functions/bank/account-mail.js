import { createHash } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret, defineString } from 'firebase-functions/params';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { warn } from 'firebase-functions/logger';

const loopsKey = defineSecret('LOOPS_API_KEY');
const zohoToken = defineSecret('ZOHO_MAIL_TOKEN');
const verifyTemplate = defineString('LOOPS_VERIFY_TEMPLATE_ID', {default:'cmxs8onz402gs0k0iwn66aqx4'});
const resetTemplate = defineString('LOOPS_RESET_TEMPLATE_ID', {default:'cmxujt7vb0hz90kzpxxr1iam2'});
const sender = defineString('ZOHO_AUTH_FROM', {default:'verification.auth@bank.bshs.r-e.kr'});
const messages = {
  verify: ['복성페이 이메일 인증', '아래 링크를 열어 이메일 인증을 완료한 뒤 복성페이 화면으로 돌아와 주세요.'],
  reset: ['복성페이 비밀번호 재설정', '아래 링크를 열어 새 비밀번호를 설정해 주세요. 직접 요청하지 않았다면 이 메일을 무시해 주세요.']
};

export async function deliverMail({kind, email, link, template, loops, zoho, from}, send = fetch) {
  const post = (url, authorization, payload) => send(url, {
    method: 'POST', headers: {Authorization: authorization, 'Content-Type': 'application/json'},
    body: JSON.stringify(payload), signal: AbortSignal.timeout(8000), redirect: 'error'
  });
  let status = 'network';
  try {
    const response = await post('https://app.loops.so/api/v1/transactional', 'Bearer '+loops, {
      transactionalId: template, email, addToAudience: false, dataVariables: {[kind === 'verify' ? 'verificationLink' : 'resetLink']:link}
    });
    status = response.status;
    if (response.ok && (await response.json()).success === true) return 'loops';
  } catch { /* The same Firebase link can be safely delivered by either sender. */ }
  warn('auth_mail_loops_fallback', {kind,status});
  const [subject, instruction] = messages[kind];
  const useTemplate = kind === 'verify';
  const response = await post('https://cpaas.zoho.com/v1.1/email'+(useTemplate ? '/template' : ''),'Zoho-enczapikey '+zoho.replace(/^Zoho-enczapikey\s+/i,''), {
    from:{address:from,name:'복성페이'}, to:[{email_address:{address:email}}],
    ...(useTemplate ? {template_alias:'bokseong-email-verification',merge_info:{verificationLink:link}}
      : {subject,textbody:instruction+'\n\n'+link}),
    track_clicks:false, track_opens:false
  });
  if (!response.ok) throw new Error('mail_delivery_failed');
  return 'zoho';
}

// Reserve both quotas in one transaction before looking up an account.
// Same public result for throttled and unknown password-reset recipients.
async function reserve(kind, email, ip) {
  const db = getFirestore();
  const rules = [[kind+':'+email, 60000, 1]];
  // Signed-in students may all use the same school Wi-Fi during signup.
  if (kind === 'reset') rules.push(['ip:'+ip, 600000, 100]);
  const refs = rules.map(([key])=>db.collection('authMailLimits').doc(createHash('sha256').update(key).digest('hex')));
  return db.runTransaction(async tx => {
    const snaps = await tx.getAll(...refs);
    const now = Date.now();
    const next = snaps.map((s,i) => s.exists && s.get('until')>now
      ? {until:s.get('until'), count:s.get('count')+1} : {until:now+rules[i][1],count:1});
    if (next.some((v,i)=>v.count>rules[i][2])) return false;
    next.forEach((v,i)=>tx.set(refs[i],v));
    return true;
  });
}

// This endpoint must also serve signed-out reset requests and unverified signups.
export const sendAccountEmail = onCall({region:'asia-northeast3', enforceAppCheck:true,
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
  if (!await reserve(kind,email.toLowerCase(),req.rawRequest.ip)) {
    if (kind === 'reset') return {ok:true};
    throw new HttpsError('resource-exhausted','1분 후 다시 시도해 주세요.');
  }
  try {
    const link = kind === 'verify' ? await auth.generateEmailVerificationLink(email) : await auth.generatePasswordResetLink(email);
    await deliverMail({kind,email,link,template:(kind==='verify'?verifyTemplate:resetTemplate).value(),
      loops:loopsKey.value(),zoho:zohoToken.value(),from:sender.value()});
  } catch (err) {
    if (kind === 'reset' && err.code === 'auth/user-not-found') return {ok:true};
    warn('auth_mail_delivery_failed',{kind});
    if (kind === 'verify') throw new HttpsError('unavailable','인증 메일 발송에 실패했습니다. 잠시 후 다시 시도해 주세요.');
  }
  return {ok:true};
});
