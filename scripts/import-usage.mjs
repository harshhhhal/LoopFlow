import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { importUsage } from '../server/maintenance.mjs';

const projectId = process.env.LOOPFLOW_FIREBASE_PROJECT;
if (!projectId) throw Error('Set LOOPFLOW_FIREBASE_PROJECT to the project to import.');
const apply = process.argv.includes('--apply');
const verify = process.argv.includes('--verify');
const db = getFirestore(initializeApp({ projectId }));
const counts = await importUsage(db, apply, verify);
console.log(projectId, apply ? 'Imported' : verify ? 'Compared' : 'Preview only', counts);
if (counts.skipped || counts.activeRooms || counts.missing || counts.mismatched) {
  console.error('Review the migration results before removing any legacy records.');
  process.exitCode = 1;
}
