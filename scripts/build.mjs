import { build } from 'esbuild';
import { mkdir, copyFile, writeFile } from 'node:fs/promises';

const directory = 'public/vendor/';
await mkdir(directory, { recursive: true });
const bundle = (file, contents, format) => build({
  stdin: { contents, resolveDir: process.cwd() }, outfile: directory + file + '.js',
  bundle: true, minify: true, legalComments: 'linked', format
});

await bundle('firebase', `
  export { initializeApp } from 'firebase/app';
  export { getAuth, GoogleAuthProvider, getRedirectResult, onAuthStateChanged, signInAnonymously,
    signInWithPopup, signInWithRedirect, signOut } from 'firebase/auth';
  export { Bytes, collection, connectFirestoreEmulator, doc, getDocFromServer, getDocs, getDocsFromServer, getFirestore, limit,
    onSnapshot, orderBy, query, runTransaction, serverTimestamp, setDoc, Timestamp,
    updateDoc, where, writeBatch } from 'firebase/firestore';
`, 'esm');

await bundle('ui', `
  import { createIcons, icons } from 'lucide';
  import QR from 'qrcode';
  window.lucide = { createIcons: () => createIcons({ icons }) };
  window.QRCode = class {
    static CorrectLevel = { H: 'H' };
    constructor(container, options) {
      const canvas = document.createElement('canvas');
      container.append(canvas);
      QR.toCanvas(canvas, options.text, {
        errorCorrectionLevel: options.correctLevel, width: options.width, margin: 2,
        color: { dark: options.colorDark, light: options.colorLight }
      });
    }
  };
`, 'iife');

for (const [pkg, file] of [['@fontsource-variable/inter', 'inter-latin-wght-normal'],
  ['@fontsource/prata', 'prata-latin-400-normal']]) {
  await copyFile('node_modules/' + pkg + '/files/' + file + '.woff2', directory + file + '.woff2');
  await copyFile('node_modules/' + pkg + '/LICENSE', directory + file + '-license.txt');
}
await writeFile(directory + 'fonts.css', `
@font-face{font-family:Inter;font-weight:100 900;font-display:swap;src:url(inter-latin-wght-normal.woff2) format('woff2')}
@font-face{font-family:Prata;font-weight:400;font-display:swap;src:url(prata-latin-400-normal.woff2) format('woff2')}
`);
