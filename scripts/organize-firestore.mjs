import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {parseArgs, isDeepStrictEqual} from 'node:util';
import {Firestore} from 'firebase-admin/firestore';
import {firestoreOptions} from './firestore-options.mjs';

const {values} = parseArgs({options: {
  project: {type: 'string'}, 'cli-auth': {type: 'boolean'},
  apply: {type: 'boolean'}, 'archive-student-copies': {type: 'string'},
}});
if (!values.project) throw Error('Specify --project PROJECT_ID.');
const db = new Firestore(await firestoreOptions(values.project, values['cli-auth']));
const sections = JSON.parse(await readFile(new URL('./firestore-sections.json', import.meta.url)));
const directory = db.collection('info/internal/sections');

function consoleUrl(path) {
  const encoded = path.split('/').map(encodeURIComponent).join('~2F');
  return 'https://console.firebase.google.com/project/' + encodeURIComponent(values.project)
    + '/firestore/databases/-default-/data/~2F' + encoded;
}

async function organize() {
  const entries = Object.entries(sections);
  return db.runTransaction(async tx => {
    const docs = await tx.getAll(...entries.map(([id]) => directory.doc(id)));
    const changed = [];
    for (const [index, [id, section]] of entries.entries()) {
      const snap = docs[index];
      const paths = {...section.collections, ...section.documents};
      const guide = {...section, links: Object.fromEntries(Object.entries(paths)
        .map(([label, path]) => [label, consoleUrl(path)]))};
      if (snap.exists && !snap.get('managedBy')) throw Error('Existing section requires review: ' + id);
      if (snap.exists && snap.get('managedBy') !== 'firestore-sections-v1') throw Error('Unknown section owner: ' + id);
      if (isDeepStrictEqual(snap.get('guide'), guide)) continue;
      changed.push(id);
      if (values.apply) {
        const fields = {managedBy: 'firestore-sections-v1', guide};
        if (snap.exists) tx.update(snap.ref, fields);
        else tx.create(snap.ref, fields);
      }
    }
    return changed;
  }, {readOnly: !values.apply});
}

function copiesMatch(old, current, backup) {
  return old.exists && current.exists && isDeepStrictEqual(old.data(), current.data())
    && (!backup.exists || isDeepStrictEqual(old.data(), backup.data()));
}

async function inspectLegacy(root) {
  const counts = {matched: 0, needsReview: 0, hasChildren: 0};
  const matches = [];
  for (const source of await db.collection(root).listDocuments()) {
    if ((await source.listCollections()).length) {
      counts.hasChildren++;
      continue;
    }
    const isStudent = root === 'studentIds';
    const destination = isStudent ? db.collection('users/_directory/studentIds').doc(source.id)
      : source.id === 'config' ? db.doc('info/site') : db.collection('info/settings/items').doc(source.id);
    const refs = [source, destination];
    if (isStudent) refs.push(db.collection('info/internal/legacyStudentIds').doc(source.id));
    const [old, current, backup] = await db.getAll(...refs);
    if (!old.exists) continue;
    if (current.exists && isDeepStrictEqual(old.data(), current.data())
      && (!backup?.exists || isDeepStrictEqual(old.data(), backup.data()))) {
      counts.matched++;
      if (isStudent) matches.push({refs, version: old.updateTime});
    } else counts.needsReview++;
  }
  return {counts, matches};
}

async function archive(matches) {
  if (matches.length > 200) throw Error('Too many copies for a single archive transaction.');
  if (!matches.length) return;
  await db.runTransaction(async tx => {
    const docs = await tx.getAll(...matches.flatMap(item => item.refs));
    for (const [index, {version}] of matches.entries()) {
      const [old, current, backup] = docs.slice(index * 3, index * 3 + 3);
      if (!copiesMatch(old, current, backup) || !old.updateTime.isEqual(version))
        throw Error('Source or destination changed. Run the preview again.');
      if (!backup.exists) tx.create(backup.ref, old.data());
      tx.delete(old.ref);
    }
  });
  for (const {refs} of matches) {
    const [old, current, backup] = await db.getAll(...refs);
    if (old.exists || !backup.exists || !current.exists || !isDeepStrictEqual(current.data(), backup.data()))
      throw Error('Archive verification failed. Check the current and archived copies.');
  }
}

try {
  const students = await inspectLegacy('studentIds');
  const settings = await inspectLegacy('settings');
  const planHash = createHash('sha256').update(JSON.stringify([values.project, students.matches.map(
    ({refs, version}) => [refs[0].path, version.seconds, version.nanoseconds]).sort()])).digest('hex');
  const approvedHash = values['archive-student-copies'];
  if (approvedHash && (!values.apply || approvedHash !== planHash))
    throw Error('Archive requires --apply and the current preview hash.');
  const changed = await organize();
  if (approvedHash) await archive(students.matches);
  console.log(JSON.stringify({project: values.project, mode: values.apply ? 'apply' : 'preview', changed,
    legacy: {settings: settings.counts, studentIds: students.counts}, planHash,
    verifiedArchived: approvedHash ? students.matches.length : 0}, null, 2));
} finally {
  await db.terminate();
}
