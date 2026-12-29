// Loaded on demand so that the interface and LAN rooms work without Firebase.
export { createRoom, joinRoom, makeRoomCode, watchRoom, deleteRoom, leaveRoomPresence, clearRoomData } from './room.js';
export { db, firebaseReady, ensureAnonymousUser } from './firebase.js';
export { addDoc, collection, doc, getDoc, onSnapshot, orderBy, query, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-firestore.js';
export { uploadRoomFile } from './storage.js';
export { connectDirectRoom, closeDirectRoom, sendRoomCleared } from './webrtc.js';
