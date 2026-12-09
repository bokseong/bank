import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {parseArgs} from 'node:util';
import {DocumentReference, Firestore} from 'firebase-admin/firestore';

const {values} = parseArgs({options:{
  project:{type:'string'}, apply:{type:'string'}, verify:{type:'boolean'}, 'cli-auth':{type:'boolean'},
}});
if (!values.project || (values.verify && values.apply)) throw Error('Specify --project and at most one of --verify or --apply PLAN_HASH.');
const mapping = JSON.parse(await readFile(new URL('./firestore-layout.json',import.meta.url)));
const clientOptions = {projectId:values.project};
if (values['cli-auth']) {
  const {credentials, Metadata} = await import('@grpc/grpc-js');
  const {selectAccount, setActiveAccount} = await import('firebase-tools/lib/auth.js');
  const {requireAuth} = await import('firebase-tools/lib/requireAuth.js');
  const {getAccessToken} = await import('firebase-tools/lib/apiv2.js');
  const options = {project:values.project};
  const account = selectAccount(undefined, process.cwd());
  if (!account) throw Error('Sign in with firebase login first.');
  setActiveAccount(options, account);
  await requireAuth(options);
  const authorization = credentials.createFromMetadataGenerator((_, callback) => {
    getAccessToken().then(token => {
      const metadata = new Metadata();
      metadata.set('authorization', 'Bearer ' + token);
      callback(null, metadata);
    }, callback);
  });
  clientOptions.sslCreds = credentials.combineChannelCredentials(credentials.createSsl(), authorization);
}
const target = new Firestore(clientOptions);
const council = new Firestore({...clientOptions,databaseId:'reservation'});

function destination(source,path) {
  const [root,id,child,...tail] = path.split('/');
  if (source === 'default' && root === 'users') return path;
  if (source === 'default' && root === 'settings') {
    return id === 'config' ? ['info/site',child,...tail].filter(Boolean).join('/') :
      ['info/settings/items',id,child,...tail].filter(Boolean).join('/');
  }
  if (source === 'reservation' && root === 'settings') return 'reservation/council/'+path;
  if (source === 'default' && root === 'festivalBooths' && ['classReservations','customerTickets'].includes(child)) {
    if (id === 'council' || id === '_alerts') throw Error('Reserved booth ID collision.');
    return ['reservation',id,child === 'classReservations' ? 'tickets' : child,...tail].join('/');
  }
  const prefix = mapping[source][root];
  if (typeof prefix !== 'string') throw Error('Unmapped source collection: '+root);
  return [prefix,id,child,...tail].filter(Boolean).join('/');
}

async function* walk(collection,source) {
  // listDocuments includes absent parents which still have subcollections.
  for (const ref of await collection.listDocuments()) {
    if (source === 'default' && ref.path === 'users/_directory') {
      if ((await ref.get()).exists) throw Error('Reserved user ID collision.');
      continue;
    }
    const snap = await ref.get();
    if (snap.exists) yield snap;
    for (const sub of await ref.listCollections()) yield* walk(sub,source);
  }
}
function checkValues(value) {
  if (value instanceof DocumentReference) throw Error('Embedded Firestore reference requires explicit conversion.');
  if (Array.isArray(value)) value.forEach(checkValues);
  else if (value && Object.getPrototypeOf(value) === Object.prototype) Object.values(value).forEach(checkValues);
}
async function inspect() {
  const plan = [], summaries = {}, seen = new Set();
  for (const [source,db] of [['default',target],['reservation',council]]) {
    for (const col of await db.listCollections()) {
      if (source === 'default' && ['bank','info','reservation'].includes(col.id)) continue;
      const summary = summaries[source+'/'+col.id] = {retained:0,identical:0,missing:0};
      for await (const snap of walk(col,source)) {
        const path = destination(source,snap.ref.path);
        if (seen.has(path)) throw Error('Two sources map to the same destination.');
        seen.add(path);
        const retained = source === 'default' && snap.ref.path === path;
        const data = snap.data();
        if (!retained) checkValues(data);
        const existing = retained ? snap : await target.doc(path).get();
        if (existing.exists && !retained && !isDeepStrictEqual(existing.data(),data)) throw Error('Destination conflict in '+col.id+'; no overwrite permitted.');
        summary[retained ? 'retained' : existing.exists ? 'identical' : 'missing']++;
        plan.push({source, snap, path, missing:!existing.exists});
      }
    }
  }
  const fingerprint = createHash('sha256').update(JSON.stringify(plan.map(({source,snap,path})=>
    [source,snap.ref.path,path,snap.updateTime.seconds,snap.updateTime.nanoseconds]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest('hex');
  console.log(JSON.stringify({project:values.project,collections:summaries,fingerprint},null,2));
  return {plan,fingerprint};
}

try {
  const {plan,fingerprint} = await inspect();
  if (values.verify && plan.some(item=>item.missing)) throw Error('Verification failed: missing destination documents.');
  if (values.apply) {
    if (values.apply !== fingerprint) throw Error('Source changed or plan hash mismatch. Run the read-only plan again.');
    for (const {snap,path,missing} of plan) {
      if (missing) await target.doc(path).create(snap.data());
    }
    const after = await inspect();
    if (after.fingerprint !== fingerprint || after.plan.some(item=>item.missing)) throw Error('Verification failed. Keep writes paused.');
  }
} finally {
  await Promise.all([target.terminate(),council.terminate()]);
}
