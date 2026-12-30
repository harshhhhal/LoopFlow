import { lanMode, lanOrigin, localBridgeAvailable, createLocalRoomWithExpiry, joinLocalRoom, deleteLocalRoom, clearLocalRoom, sendLocalMessage, uploadLocalFile, watchLocalRoom } from './lan.js';
import { RoomNotice, MAX_FILE_SIZE, FILE_LIMIT_MESSAGE, getMimeType, isImageFile, dataUrlToBlob, formatBytes, formatMessageText } from './utils.js';


let cloud;
async function loadCloud() {
  if (cloud) return;
  let timeout;
  try {
    const sdk = await Promise.race([
      import('./cloud.js'),
      new Promise((_, reject) => { timeout = setTimeout(reject, 12000); })
    ]);
    if (!sdk.firebaseReady) throw new Error();
    cloud = sdk;
  } catch {
    throw new RoomNotice('Could not connect. Check your internet connection and reload the page.');
  } finally {
    clearTimeout(timeout);
  }
}

const modal = document.querySelector('#room-modal');
const modalContent = document.querySelector('#modal-content');
const toast = document.querySelector('#toast');
const landingView = document.querySelector('#landing-view');
const chatView = document.querySelector('#chat-view');
const compactRoom = matchMedia('(max-width: 768px), (pointer: coarse) and (max-height: 520px)');
const touchInput = matchMedia('(pointer: coarse)');
const isChatPage = document.body.classList.contains('chat-page');

let toastTimer;
let deletedRoomCountdownInterval;
let createRoomEnterTimer;
let waitingCountdown;
let stopMessages;
let stopFiles;
let stopRoomPresence;
let stopCreateRoomWatch;
let roomCountdownInterval;
let currentRoomCode = null;
let currentConnectionMode = lanMode ? 'lan' : 'firebase';
let isRoomHost = false;
let stopLocalRoom;
let currentSharedFiles = [];
let latestRoomFiles = [];
let isDownloadingAllFiles = false;
let directFileBuffer = null;
let directSharedMessages = [];
let latestRoomMessages = [];
const failedMessages = new Map();
let activeUploadMessage = null;
let activeUploadMessages = [];
let recentlyCompletedUploadPaths = new Set();
const activeDownloadProgress = new Map();
let modalResolve = null;
let qrScanStream = null;
let qrScanFrame = null;
let scanSession = 0;
function makeClientId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
function getSenderName() {
  return /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'Phone' : 'PC';
}
window.loopFlowUserId ||= (lanMode && sessionStorage.getItem('loopflow_lan_id')) || makeClientId();
if (lanMode) sessionStorage.setItem('loopflow_lan_id', window.loopFlowUserId);

function chatUrl(code, creator = false) {
  const isLocalOrHtml = location.protocol === 'file:' || location.pathname.endsWith('.html');
  const route = isLocalOrHtml ? 'chat.html' : '/chat';
  return `${route}?room=${encodeURIComponent(code)}${creator ? '&creator=1' : ''}`;
}

function homeUrl() {
  return location.protocol === 'file:' || location.pathname.endsWith('.html') ? 'index.html' : '/';
}

if (location.protocol === 'file:') {
  document.querySelectorAll('a[href="/"]').forEach(link => { link.href = homeUrl(); });
}

function roomErrorMessage(error, fallback) {
  if (error instanceof RoomNotice) return error.message;
  if (error?.name === 'TimeoutError' || !navigator.onLine) return 'Check your connection and try again.';
  return fallback;
}

async function handleRoomListenerError(error, roomId, fallback) {
  if (error?.code === 'permission-denied') {
    try {
      const roomSnapshot = await cloud.getDoc(cloud.doc(cloud.db, 'rooms', roomId));
      const room = roomSnapshot.exists() ? roomSnapshot.data() : null;
      if (!room || room.status !== 'active' || (room.expiresAt?.toMillis && room.expiresAt.toMillis() <= Date.now())) return;
    } catch {}
  }
  if (currentRoomCode === roomId) showToast(roomErrorMessage(error, fallback));
}

function showToast(message) {
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

let returnFocus;
function focusDialog() {
  const first = modalContent.querySelector('input, #modal-cancel-action, .is-selected, #enter-created-room, #deleted-room-home');
  (first || modal.querySelector('#modal-close')).focus();
}

modal?.addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const targets = [...modal.querySelectorAll('input, button, a[href]')]
    .filter(node => !node.disabled && node.getClientRects().length);
  const first = targets[0], last = targets.at(-1);
  if (!first) return;
  if (event.shiftKey && document.activeElement === first || !event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
});

function openModal(content) {
  if (!modal || !modalContent) return;
  if (content !== undefined) modalContent.innerHTML = content;
  const heading = modalContent.querySelector('.modal-title');
  if (heading) heading.id = 'modal-title';
  if (modal.hidden) {
    returnFocus = document.activeElement;
    (landingView || chatView).inert = true;
  }
  modal.hidden = false;
  window.lucide?.createIcons();
  focusDialog();
}

function closeModal() {
  if (modal.hidden || modal.querySelector('.room-closed-notice')) return;
  stopQrScanner();
  stopCreateRoomWatch?.();
  stopCreateRoomWatch = null;
  clearInterval(waitingCountdown);
  clearTimeout(createRoomEnterTimer);
  createRoomEnterTimer = null;
  modal?.querySelector('.room-modal')?.classList.remove('room-create-flow');
  modal?.querySelector('.room-modal')?.classList.remove('room-closed-notice');
  if (modalContent) delete modalContent.dataset.createRoomState;
  modal.hidden = true;
  (landingView || chatView).inert = false;
  returnFocus?.focus({ preventScroll: true });
  returnFocus = null;
  if (modalResolve) {
    const resolve = modalResolve;
    modalResolve = null;
    resolve(false);
  }
}

function confirmInModal({ title, message, confirmLabel = 'Confirm' }) {
  return new Promise(resolve => {
    modalResolve = resolve;
    openModal(`<div class="eyebrow">PLEASE CONFIRM</div><h2 class="modal-title">${escapeHtml(title)}</h2><p class="modal-copy">${escapeHtml(message)}</p><div class="modal-actions"><button class="button button-ghost" id="modal-cancel-action" type="button">Cancel</button><button class="button button-primary" id="modal-confirm-action" type="button">${escapeHtml(confirmLabel)}</button></div>`);
    modalContent.querySelector('#modal-cancel-action')?.addEventListener('click', closeModal);
    modalContent.querySelector('#modal-confirm-action')?.addEventListener('click', () => {
      modalResolve = null;
      closeModal();
      resolve(true);
    });
  });
}

function stopQrScanner() {
  scanSession++;
  if (qrScanFrame) cancelAnimationFrame(qrScanFrame);
  qrScanFrame = null;
  qrScanStream?.getTracks().forEach(track => track.stop());
  qrScanStream = null;
  const video = document.querySelector('#join-qr-video');
  if (video) {
    video.pause();
    video.srcObject = null;
  }
  const scanner = document.querySelector('#join-scanner');
  const scanButton = document.querySelector('#scan-room-btn');
  if (scanner) scanner.hidden = true;
  const status = document.querySelector('#join-scanner-status');
  if (status) status.textContent = '';
  if (scanButton) scanButton.hidden = false;
}

function scannedRoom(value) {
  const raw = String(value || '').trim();
  if (/^\d{3}\s?\d{3}$/.test(raw)) return { code: raw.replace(/\s/g, '') };
  try {
    const url = new URL(raw);
    const code = url.searchParams.get('room');
    if (!/^\d{6}$/.test(code || '')) return null;
    if (url.searchParams.get('mode') !== 'lan') return { code };
    // Only open a LAN companion on a private IPv4 address after confirmation.
    const local = /^(?:192\.168|10\.\d+|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(url.hostname);
    if (!local || !['http:', 'https:'].includes(url.protocol) || url.pathname !== '/chat') return null;
    return { code, localOrigin: url.origin };
  } catch {
    return null;
  }
}

async function startQrScanner() {
  const scanner = document.querySelector('#join-scanner');
  const video = document.querySelector('#join-qr-video');
  const status = document.querySelector('#join-scanner-status');
  const scanButton = document.querySelector('#scan-room-btn');
  if (!scanner || !video || !status || !scanButton) return;
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
    status.textContent = 'QR scanning is not supported here. Enter the six digits below.';
    scanner.hidden = true;
    scanButton.hidden = true;
    document.querySelector('#join-code')?.focus();
    return;
  }

  stopQrScanner();
  const session = scanSession;
  scanner.hidden = false;
  scanButton.hidden = true;
  status.textContent = 'Allow camera access, then point it at the room QR.';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    if (session !== scanSession) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    qrScanStream = stream;
    video.srcObject = stream;
    await video.play();
    if (session !== scanSession) return;
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    const scan = async () => {
      if (!qrScanStream || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        qrScanFrame = requestAnimationFrame(scan);
        return;
      }
      try {
        const barcodes = await detector.detect(video);
        if (session !== scanSession) return;
        const room = barcodes.map(barcode => scannedRoom(barcode.rawValue)).find(Boolean);
        if (room) {
          stopQrScanner();
          openQrRoomConfirmation(room);
          return;
        }
      } catch {}
      if (session === scanSession) qrScanFrame = requestAnimationFrame(scan);
    };
    qrScanFrame = requestAnimationFrame(scan);
  } catch (error) {
    if (session !== scanSession) return;
    stopQrScanner();
    document.querySelector('#join-code')?.focus();
    status.textContent = error?.name === 'NotAllowedError'
      ? 'Camera access was blocked. Enter the six digits below instead.'
      : 'Could not start the camera. Enter the six digits below instead.';
  }
}

function openQRModal() {
  if (!currentRoomCode) return;
  const code = currentRoomCode;
  const formattedCode = `${code.slice(0, 3)} ${code.slice(3)}`;
  const roomUrl = `${location.origin}/chat?room=${code}${currentConnectionMode === 'lan' ? '&mode=lan' : ''}`;

  openModal(`
    <div class="qr-modal-view">
      <h2 class="modal-title">Room ${escapeHtml(formattedCode)}</h2>
      <p class="modal-copy">Scan this code on your other device.</p>
      <div class="qr-large-card" id="modal-qr-container"></div>
      <button class="button button-outline" id="copy-qr-link-btn" type="button">
        <i data-lucide="copy"></i> <span>Copy room link</span>
      </button>
    </div>
  `);

  const container = document.querySelector('#modal-qr-container');
  if (!window.QRCode) {
    container.hidden = true;
    modalContent.querySelector('.modal-copy').textContent = 'Copy the link or enter the code on your other device.';
  }
  if (container && window.QRCode) {
    new window.QRCode(container, {
      text: roomUrl,
      width: 216,
      height: 216,
      colorDark: '#0f172a',
      colorLight: '#ffffff',
      correctLevel: window.QRCode.CorrectLevel.H
    });
    const img = container.querySelector('img, canvas');
    if (img) {
      img.style.width = '100%';
      img.style.height = '100%';
    }
    addQrLogo(container);
  }

  document.querySelector('#copy-qr-link-btn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(roomUrl);
      showToast('Room link copied');
    } catch {
      showToast('Could not copy link');
    }
  });
}

function addQrLogo(container) {
  container.style.position = 'relative';
  const logo = document.createElement('img');
  logo.className = 'qr-center-logo';
  logo.src = new URL('../assets/favicon.svg', import.meta.url).href;
  logo.alt = 'LoopFlow';
  logo.setAttribute('aria-hidden', 'true');
  Object.assign(logo.style, {
    position: 'absolute', left: '50%', top: '50%', zIndex: '10',
    width: 'clamp(28px, 24%, 44px)', height: 'clamp(28px, 24%, 44px)',
    transform: 'translate(-50%, -50%)', display: 'block', objectFit: 'contain',
    border: '3px solid #fff', borderRadius: '50%', background: '#fff', padding: '5px',
    boxSizing: 'border-box', boxShadow: '0 1px 5px rgba(15, 23, 42, .25)', pointerEvents: 'none'
  });
  container.append(logo);
}

document.querySelector('.open-room-qr')?.addEventListener('click', openQRModal);

function renderMessages(messages) {
  const list = document.querySelector('#room-messages');
  if (!list) return;
  if (list.dataset.uploadCancelHandlerBound !== 'true') {
    list.addEventListener('click', event => {
      const retry = event.target.closest('[data-retry]');
      if (retry) {
        const failed = failedMessages.get(retry.dataset.retry);
        if (failed) void sendMessage(failed.content, failed.id);
        return;
      }
      const cancelButton = event.target.closest('.upload-bubble-cancel');
      if (!cancelButton) return;

      event.preventDefault();
      event.stopPropagation();

      const controller = currentUploadController;
      if (!controller || uploadCancelled) return;

      uploadCancelled = true;
      void markActiveUploadCancelled();

      try {
        controller.abort();
      } catch {}

      currentUploadController = null;
    });
    list.dataset.uploadCancelHandlerBound = 'true';
  }
  latestRoomMessages = Array.isArray(messages) ? messages : [];
  // Canceled upload records are persisted as room messages, so reconstruct the
  // local render state whenever the room snapshot is refreshed.
  const persistedCancelledUploads = latestRoomMessages.filter(message =>
    (message.type === 'uploading-folder' || message.type === 'uploading') && message.status === 'cancelled'
  );
  for (const saved of persistedCancelledUploads) pendingCancellations.delete(saved.cancelId);
  cancelledUploadMessages = [...persistedCancelledUploads, ...pendingCancellations.values()];
  renderFiles(latestRoomFiles);
  const wasNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
  const folderMessages = new Map();
  const timelineMessages = [];
  const getMessageTime = message => {
    if (message.createdAt?.toMillis) return message.createdAt.toMillis();
    if (message.createdAt?.seconds) return Number(message.createdAt.seconds) * 1000;
    if (typeof message.createdAt === 'number') return message.createdAt;
    if (typeof message.clientCreatedAt === 'number') return message.clientCreatedAt;
    return 0;
  };
  [...latestRoomMessages, ...directSharedMessages].forEach(message => {
    if ((message.type === 'uploading-folder' || message.type === 'uploading') && message.status === 'cancelled') return;
    const path = String(message.filePath || '');
    if (message.type === 'file' && activeUploadMessages.some(upload =>
      upload.status === 'completed' &&
      (message.senderId === window.loopFlowUserId || !message.senderId) &&
      path === upload.fileName
    )) return;
    if (activeUploadMessage?.type === 'uploading-folder' &&
        path.startsWith(`${activeUploadMessage.folderName}/`) &&
        (!message.senderId || message.senderId === window.loopFlowUserId)) return;
    const belongsToCancelledBatch = cancelledUploadMessages.some(upload =>
      upload.type === 'uploading-folder' &&
      upload.status === 'cancelled' &&
      (!message.senderId || !upload.senderId || message.senderId === upload.senderId) &&
      upload.completedUploadPaths?.includes(path) &&
      Number(message.clientCreatedAt || getMessageTime(message)) <=
        Number(upload.cancelledAt || getMessageTime(upload))
    );
    if (belongsToCancelledBatch) return;
    const separator = message.type === 'file' ? path.indexOf('/') : -1;
    if (separator > 0) {
      const folderName = path.slice(0, separator);
      if (!folderMessages.has(folderName)) {
        folderMessages.set(folderName, { ...message, type: 'folder', folderName, folderFiles: [], createdAt: message.createdAt });
      }
      const folder = folderMessages.get(folderName);
      folder.folderFiles.push(message);
      if (getMessageTime(message) < getMessageTime(folder)) {
        folder.createdAt = message.createdAt;
        folder.clientCreatedAt = message.clientCreatedAt;
      }
    } else {
      timelineMessages.push(message);
    }
  });
  const liveUploadMessages = activeUploadMessages.length
    ? activeUploadMessages
    : (activeUploadMessage ? [activeUploadMessage] : []);
  liveUploadMessages.forEach(upload => {
    // Completed queue bubbles temporarily stand in for their persisted file
    // messages until the whole selection finishes.
    const uploadAlreadyInTimeline = timelineMessages.some(message =>
      message.type === 'file' &&
      (message.senderId === window.loopFlowUserId || !message.senderId) &&
      (message.filePath || message.fileName) === (upload.fileName || upload.currentFilePath)
    );
    if (upload.status !== 'completed' && !uploadAlreadyInTimeline) timelineMessages.push(upload);
    if (upload.status === 'completed') timelineMessages.push(upload);
  });
  timelineMessages.push(...cancelledUploadMessages, ...failedMessages.values());
  timelineMessages.push(...folderMessages.values());
  timelineMessages.sort((first, second) => getMessageTime(first) - getMessageTime(second));
  const senderNames = new Map();
  timelineMessages.forEach(message => {
    if (!message.senderId || !message.senderName || message.senderName === 'Device') return;
    if (!senderNames.has(message.senderId)) senderNames.set(message.senderId, message.senderName);
  });
  const displaySenderName = message => senderNames.get(message.senderId) || message.senderName || 'Device';
  const renderedMessages = timelineMessages.length ? timelineMessages.map(message => {
    const isOwn = message.senderId === window.loopFlowUserId;
    const filePath = String(message.filePath || '');
    const fileSettleClass = message.type === 'file' && recentlyCompletedUploadPaths.has(filePath) ? ' upload-file-settle' : '';
    const timestamp = message.createdAt?.toDate
      ? message.createdAt.toDate()
      : typeof message.createdAt === 'number'
        ? new Date(message.createdAt)
        : typeof message.clientCreatedAt === 'number'
          ? new Date(message.clientCreatedAt)
          : null;
    const timeStr = timestamp ? timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'now';
    if (message.type === 'failed') {
      return `<div class="room-message room-message-own">
        <div class="message-bubble"><p>${escapeHtml(message.content)}</p></div>
        <button type="button" class="retry-send" data-retry="${message.id}">Message not sent · Retry</button>
      </div>`;
    }
    if (message.type === 'folder') {
      const totalSize = message.folderFiles.reduce((total, file) => total + Number(file.fileSize || 0), 0);
      return `<div class="room-message ${isOwn ? 'room-message-own' : ''}" data-message-id="${message.id || ''}">
        ${!isOwn ? `<div class="message-sender-meta"><span class="message-sender">${escapeHtml(displaySenderName(message))}</span></div>` : ''}
        <div class="message-bubble-row">
          <div class="message-bubble message-bubble-file message-bubble-folder">
            <button class="shared-file-card shared-folder-card" type="button" data-folder-name="${escapeHtml(message.folderName)}" data-download-key="timeline-folder:${escapeHtml(message.folderName)}" aria-label="Download ${escapeHtml(message.folderName)} as ZIP">
              <span class="file-chip folder-chip"><i data-lucide="folder-open"></i></span>
              <div class="file-info-group">
                <b class="file-card-title" title="${escapeHtml(message.folderName)}">${escapeHtml(message.folderName)}</b>
                <small class="file-card-sub">${message.folderFiles.length} file${message.folderFiles.length === 1 ? '' : 's'} · ${formatBytes(totalSize)}</small>
              </div>
              <span class="file-action-icon" aria-label="Download ZIP"><i data-lucide="download"></i></span>
            </button>
            <div class="message-footer"><time>${timeStr}</time></div>
          </div>
        </div>
      </div>`;
    }
    if (message.type === 'uploading-folder' && message.status === 'cancelled') {
      return `<div class="room-message ${isOwn ? 'room-message-own' : ''}" data-message-id="cancelled-upload" data-cancel-id="${escapeHtml(message.cancelId || message.id || '')}">
        <div class="message-bubble message-bubble-file upload-timeline-bubble upload-cancelled">
          <div class="upload-bubble-header">
            <div class="upload-bubble-icon"><i data-lucide="circle-x"></i></div>
            <div class="upload-bubble-info">
              <span class="upload-bubble-name" title="${escapeHtml(message.folderName)}">${escapeHtml(message.folderName)}</span>
              <span class="upload-bubble-size">${message.completedFiles || 0} of ${message.totalFiles || 0} files · Canceled</span>
            </div>
          </div>
        </div>
      </div>`;
    }
    if (message.type === 'uploading-folder') {
      const uploadProgress = Math.max(0, Math.min(100, Number(message.progress) || 0));
      return `<div class="room-message room-message-own" data-message-id="active-upload" data-upload-id="${escapeHtml(message.uploadId || 'active')}">
        <div class="message-bubble message-bubble-file upload-timeline-bubble">
          <div class="upload-bubble-header">
            <div class="upload-bubble-icon"><i data-lucide="folder-open"></i></div>
            <div class="upload-bubble-info">
              <span class="upload-bubble-name" title="${escapeHtml(message.folderName)}">${escapeHtml(message.folderName)}</span>
              <span class="upload-bubble-size">${message.completedFiles || 0} of ${message.totalFiles} files · Uploading…</span>
            </div>
            ${message.status === 'completed' ? '' : '<button type="button" class="upload-bubble-cancel" data-cancel-upload title="Cancel folder upload" aria-label="Cancel folder upload"><i data-lucide="x"></i></button>'}
          </div>
          <div class="upload-bubble-progress-row">
            <div class="upload-bubble-progress" role="progressbar" aria-label="Folder upload progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${uploadProgress}">
              <span class="upload-bubble-progress-fill" data-upload-progress="${escapeHtml(message.uploadId || 'active')}" style="width: ${uploadProgress}%"></span>
            </div>
            <span class="upload-bubble-percent" data-upload-percent="${escapeHtml(message.uploadId || 'active')}">${message.status === 'queued' ? 'Waiting' : message.status === 'completed' ? 'Done' : `${uploadProgress}%`}</span>
          </div>
        </div>
      </div>`;
    }
    if (message.type === 'uploading' && message.status === 'cancelled') {
      return `<div class="room-message ${isOwn ? 'room-message-own' : ''}" data-message-id="cancelled-upload">
        <div class="message-bubble message-bubble-file upload-timeline-bubble upload-cancelled">
          <div class="upload-bubble-header">
            <div class="upload-bubble-icon"><i data-lucide="circle-x"></i></div>
            <div class="upload-bubble-info">
              <span class="upload-bubble-name" title="${escapeHtml(message.fileName)}">${escapeHtml(message.fileName)}</span>
              <span class="upload-bubble-size">Canceled</span>
            </div>
          </div>
        </div>
      </div>`;
    }
    if (message.type === 'uploading') {
      const uploadProgress = Math.max(0, Math.min(100, Number(message.progress) || 0));
      return `<div class="room-message room-message-own" data-message-id="active-upload" data-upload-id="${escapeHtml(message.uploadId || 'active')}">
        <div class="message-bubble message-bubble-file upload-timeline-bubble">
          <div class="upload-bubble-header">
            <div class="upload-bubble-icon">
              <i data-lucide="${escapeHtml(message.icon || 'upload-cloud')}"></i>
            </div>
            <div class="upload-bubble-info">
              <span class="upload-bubble-name" title="${escapeHtml(message.fileName)}">${escapeHtml(message.fileName)}</span>
              <span class="upload-bubble-size">${message.status === 'queued' ? 'Waiting to upload' : message.status === 'completed' ? 'Uploaded' : 'Uploading…'}</span>
            </div>
            ${message.status === 'completed' ? '' : '<button type="button" class="upload-bubble-cancel" data-cancel-upload title="Cancel uploads" aria-label="Cancel uploads"><i data-lucide="x"></i></button>'}
          </div>
          <div class="upload-bubble-progress-row">
            <div class="upload-bubble-progress" role="progressbar" aria-label="File upload progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${uploadProgress}">
              <span class="upload-bubble-progress-fill" data-upload-progress="${escapeHtml(message.uploadId || 'active')}" style="width: ${uploadProgress}%"></span>
            </div>
            <span class="upload-bubble-percent" data-upload-percent="${escapeHtml(message.uploadId || 'active')}">${message.status === 'queued' ? 'Waiting' : message.status === 'completed' ? 'Done' : `${uploadProgress}%`}</span>
          </div>
        </div>
      </div>`;
    }
    if (message.type === 'file') {
      const ext = (message.fileName?.split('.').pop() || 'FILE').slice(0, 4).toUpperCase();
      const isImg = isImageFile(message.fileName, message.fileType) && !message.fileURL?.startsWith('chunked:');
      
      if (isImg) {
        return `<div class="room-message ${isOwn ? 'room-message-own' : ''}${fileSettleClass}" data-message-id="${message.id || ''}">
          ${!isOwn ? `<div class="message-sender-meta"><span class="message-sender">${escapeHtml(displaySenderName(message))}</span></div>` : ''}
          <div class="message-bubble-row">
            <div class="message-bubble message-bubble-file message-bubble-image">
              <a class="file-image-card shared-file-card" href="${message.fileURL}" data-filename="${escapeHtml(message.fileName)}" data-filetype="${escapeHtml(message.fileType || '')}" data-filesize="${Number(message.fileSize || 0)}" data-download-key="message:${escapeHtml(message.id || message.fileName)}" target="_blank" rel="noopener" download="${escapeHtml(message.fileName)}">
                <div class="image-preview-wrap">
                  <img class="file-preview-img" src="${message.fileURL}" alt="${escapeHtml(message.fileName)}" loading="lazy" onload="this.classList.add('is-loaded')">
                  <div class="image-preview-overlay">
                    <span class="image-download-badge"><i data-lucide="download"></i> Download</span>
                  </div>
                </div>
                <div class="file-image-caption">
                  <div class="file-image-details">
                    <span class="file-image-name" title="${escapeHtml(message.fileName)}">${escapeHtml(message.fileName)}</span>
                    <span class="file-image-size">${formatBytes(message.fileSize)}</span>
                  </div>
                  <div class="message-footer"><time>${timeStr}</time></div>
                </div>
              </a>
            </div>
          </div>
        </div>`;
      }

      return `<div class="room-message ${isOwn ? 'room-message-own' : ''}${fileSettleClass}" data-message-id="${message.id || ''}">
        ${!isOwn ? `<div class="message-sender-meta"><span class="message-sender">${escapeHtml(displaySenderName(message))}</span></div>` : ''}
        <div class="message-bubble-row">
          <div class="message-bubble message-bubble-file">
            <a class="shared-file-card" href="${message.fileURL}" data-filename="${escapeHtml(message.fileName)}" data-filetype="${escapeHtml(message.fileType || '')}" data-filesize="${Number(message.fileSize || 0)}" data-download-key="message:${escapeHtml(message.id || message.fileName)}" target="_blank" rel="noopener" download="${escapeHtml(message.fileName)}">
              <span class="file-chip">${ext}</span>
              <div class="file-info-group">
                <b class="file-card-title" title="${escapeHtml(message.fileName)}">${escapeHtml(message.fileName)}</b>
                <small class="file-card-sub">${formatBytes(message.fileSize)}</small>
              </div>
              <span class="file-action-icon" aria-label="Download file"><i data-lucide="download"></i></span>
            </a>
            <div class="message-footer"><time>${timeStr}</time></div>
          </div>
        </div>
      </div>`;
    }
    return `<div class="room-message ${isOwn ? 'room-message-own' : ''}">
      ${!isOwn ? `<div class="message-sender-meta"><span class="message-sender">${escapeHtml(message.senderName || 'Device')}</span></div>` : ''}
      <div class="message-bubble-row">
        <div class="message-bubble message-copy-target" role="button" tabindex="0" data-copy="${escapeHtml(message.content)}" aria-label="Copy message">
          ${renderMessageBody(message.content)}
          <div class="message-footer"><time>${timeStr}</time></div>
        </div>
      </div>
    </div>`;
  }).join('') : '<div class="room-empty"><i data-lucide="sparkles" class="room-empty-icon"></i><b>This room is ready</b><p>Messages and shared files will appear here.</p></div>';
  timelineMessages.forEach(message => {
    if (message.type === 'file') recentlyCompletedUploadPaths.delete(String(message.filePath || ''));
  });
  const messagesChanged = list.dataset.renderedMarkup !== renderedMessages;
  if (messagesChanged) {
    list.innerHTML = renderedMessages;
    list.dataset.renderedMarkup = renderedMessages;
    window.lucide?.createIcons();
    restoreDownloadProgress(list);
  }
  if (activeUploadMessage && !uploadCancelled) updateUploadProgressUI(activeUploadMessage.progress || 0);
  if (messagesChanged && !list.clientHeight) list.dataset.unread = 'true';
  if (wasNearBottom) list.scrollTop = list.scrollHeight;
  if (messagesChanged) {
    list.querySelectorAll('.message-copy-target').forEach(messageBubble => {
      messageBubble.addEventListener('click', event => {
        if (event.target.closest('a, button') || window.getSelection()?.toString()) return;
        copyText(messageBubble.dataset.copy, messageBubble);
      });
      messageBubble.addEventListener('keydown', event => {
        if (event.target !== messageBubble || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        copyText(messageBubble.dataset.copy, messageBubble);
      });
    });
    list.querySelectorAll('.message-copy-button').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      copyText(button.dataset.copy, button);
    }));
    list.querySelectorAll('.shared-file-card').forEach(link => {
      link.addEventListener('click', event => {
        if (link.dataset.folderName) {
          event.preventDefault();
          downloadFolderSharedFiles(link.dataset.folderName, link);
          return;
        }
        const fileName = link.dataset.filename || link.getAttribute('download') || '';
        const fileType = link.dataset.filetype || '';
        handleFileCardClick(event, link, fileName, fileType);
      });
    });
  }
}

function handleDirectMessage(message) {
  if (message.type === 'file-start') {
    directFileBuffer = { name: message.name, mime: message.mime || 'application/octet-stream', size: message.size, chunks: [], received: 0 };
    return;
  }
  if (message.type === 'file-chunk' && directFileBuffer) {
    directFileBuffer.chunks.push(message.data);
    directFileBuffer.received += message.data.byteLength || 0;
    return;
  }
  if (message.type === 'file-end' && directFileBuffer) {
    const file = directFileBuffer;
    directFileBuffer = null;
    const url = URL.createObjectURL(new Blob(file.chunks, { type: file.mime }));
    addDirectFileMessage(file.name, file.mime, file.size, url, 'remote-direct', file.senderName);
  }
  if (message.type === 'room-cleared') {
    pendingCancellations.clear();
    clearDirectFileMessages();
    if (!isRoomHost) {
      showToast('Host cleared the room');
    }
  }
}

function addDirectFileMessage(fileName, fileType, fileSize, fileURL, senderId, senderName) {
  directSharedMessages.push({
    id: `direct-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    fileName: fileName || 'loopflow-file',
    fileType: fileType || 'application/octet-stream',
    fileSize: Number(fileSize || 0),
    fileURL,
    senderId,
    senderName: senderName || (senderId === window.loopFlowUserId ? 'You' : 'Device'),
    type: 'file',
    createdAt: Date.now()
  });
  renderMessages(latestRoomMessages);
}

function clearDirectFileMessages() {
  directSharedMessages.forEach(message => {
    if (message.fileURL?.startsWith('blob:')) URL.revokeObjectURL(message.fileURL);
  });
  directSharedMessages = [];
}

async function handleFileCardClick(event, link, fileName = '', fileType = '') {
  const rawHref = link.getAttribute('href');
  if (!rawHref || rawHref === '#') return;
  event.preventDefault();
  if (link.classList.contains('is-downloading') || activeDownloadProgress.has(link.dataset.downloadKey)) return;
  link.classList.add('is-downloading');
  const downloadName = link.getAttribute('download') || fileName || 'download';
  updateDownloadProgress(link, null, 'Downloading…');
  const resolvedMime = getMimeType(fileName, fileType);
  try {
    let blob;
    if (rawHref.startsWith('chunked:')) {
      const parts = rawHref.split(':');
      const fileId = parts[1];
      blob = await downloadChunkedFile(currentRoomCode, fileId, resolvedMime, downloadName,
        (loaded, total) => updateDownloadProgress(link, total ? loaded / total * 100 : null, 'Downloading…'));
    } else {
      blob = await getFileBlob({ fileURL: rawHref, fileName, fileType, fileSize: Number(link.dataset.filesize || 0) },
        (loaded, total) => updateDownloadProgress(link, total ? loaded / total * 100 : null, 'Downloading…'));
    }
    const blobUrl = URL.createObjectURL(blob);
    triggerBlobDownload(blobUrl, downloadName);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    finishDownloadProgress(link, 'Downloaded');
  } catch (error) {
    console.error('File download error:', error);
    finishDownloadProgress(link, 'Download failed');
  }
}

function triggerBlobDownload(blobUrl, fileName) {
  const tempA = document.createElement('a');
  tempA.href = blobUrl;
  tempA.download = fileName;
  document.body.appendChild(tempA);
  tempA.click();
  tempA.remove();
}

function dataUrlToUint8Array(dataUrl) {
  const base64 = dataUrl.split(',')[1] || dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

function downloadProgressNodes(key) {
  if (!key) return [];
  return [...document.querySelectorAll('[data-download-key]')].filter(node => node.dataset.downloadKey === key);
}

function updateDownloadProgress(element, percent, status, restoredState = null) {
  const key = element?.dataset.downloadKey;
  if (!element || !key) return;
  const state = restoredState || { percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null, status };
  activeDownloadProgress.set(key, state);
  const nodes = downloadProgressNodes(key);
  if (!nodes.includes(element)) nodes.push(element);
  nodes.forEach(node => {
    node.classList.toggle('is-downloading', status !== 'Downloaded' && status !== 'Download failed');
    const host = node.closest('.message-bubble-file') || node;
    let progress = host.querySelector(':scope > .download-progress');
    if (!progress) {
      progress = document.createElement('div');
      progress.className = 'download-progress';
      progress.innerHTML = '<div class="download-progress-row"><span class="download-progress-status"></span><span class="download-progress-percent"></span></div><div class="download-progress-track"><div class="download-progress-fill"></div></div>';
      host.append(progress);
    }
    progress.querySelector('.download-progress-status').textContent = state.status;
    const percentLabel = progress.querySelector('.download-progress-percent');
    percentLabel.textContent = state.percent === null ? '' : `${Math.round(state.percent)}%`;
    percentLabel.hidden = state.percent === null;
    progress.querySelector('.download-progress-fill').style.width = `${state.percent ?? 0}%`;
    progress.querySelector('.download-progress-track').hidden = state.percent === null;
  });
}

function restoreDownloadProgress(container) {
  if (!container) return;
  for (const [key, state] of activeDownloadProgress) {
    const nodes = [...container.querySelectorAll('[data-download-key]')].filter(node => node.dataset.downloadKey === key);
    nodes.forEach(node => updateDownloadProgress(node, state.percent, state.status, state));
  }
}

function finishDownloadProgress(element, status) {
  const key = element?.dataset.downloadKey;
  if (!element || !key) return;
  const previous = activeDownloadProgress.get(key);
  updateDownloadProgress(element, status === 'Downloaded' ? 100 : previous?.percent ?? null, status);
  const state = activeDownloadProgress.get(key);
  downloadProgressNodes(key).forEach(node => node.classList.remove('is-downloading'));
  setTimeout(() => {
    if (activeDownloadProgress.get(key) !== state) return;
    downloadProgressNodes(key).forEach(node => {
      const host = node.closest('.message-bubble-file') || node;
      host.querySelector(':scope > .download-progress')?.remove();
    });
    activeDownloadProgress.delete(key);
  }, 1400);
}

async function downloadChunkedFile(roomId, fileId, mimeType = 'application/octet-stream', fileName = 'download', onProgress = null) {
  const fileSnapshot = await cloud.getDoc(cloud.doc(cloud.db, 'rooms', roomId, 'files', fileId));
  if (!fileSnapshot.exists()) throw new Error('File metadata is missing.');
  const metadata = fileSnapshot.data();
  const chunkCount = Number(metadata.chunkCount || 0);
  const totalBytes = Number(metadata.fileSize || 0);
  if (!Number.isSafeInteger(chunkCount) || chunkCount < 0) throw new Error('File chunk metadata is invalid.');
  const byteArrays = [];
  let loadedBytes = 0;
  for (let index = 0; index < chunkCount; index++) {
    const chunkId = String(index).padStart(6, '0');
    const chunkSnapshot = await cloud.getDoc(cloud.doc(cloud.db, 'rooms', roomId, 'files', fileId, 'chunks', chunkId));
    if (!chunkSnapshot.exists()) throw new Error(`Missing file part ${index + 1}`);
    const bytes = dataUrlToUint8Array(String(chunkSnapshot.data().data || ''));
    byteArrays.push(bytes);
    loadedBytes += bytes.byteLength;
    onProgress?.(loadedBytes, totalBytes);
  }
  return new Blob(byteArrays, { type: mimeType || 'application/octet-stream' });
}

function looksLikeCode(content) {
  const text = String(content).trim();
  return /^(?:public\s+(?:class|static)|class\s+\w+|def\s+\w+|import\s+\w+|from\s+\w+\s+import|<\/?[a-z][\s\S]*>|[.#][\w-]+\s*\{)[\s\S]*/i.test(text)
    || (/\{[\s\S]*\}/.test(text) && /(?:;|=>|\breturn\b|\bconst\b|\blet\b|\bvar\b)/.test(text));
}

function codeBlock(code, language = '') {
  const label = language ? language.toUpperCase() : 'CODE';
  return `<div class="message-code"><div class="message-code-head"><span>${escapeHtml(label)}</span></div><pre><code>${escapeHtml(code)}</code></pre></div>`;
}

function renderMessageBody(content) {
  const text = String(content || '');
  const fenced = /```([\w+-]+)?\s*\n([\s\S]*?)```/g;
  if (fenced.test(text)) {
    fenced.lastIndex = 0;
    let cursor = 0;
    let match;
    let html = '<div class="message-rich-text">';
    while ((match = fenced.exec(text))) {
      if (match.index > cursor) html += `<p>${formatMessageText(text.slice(cursor, match.index)).replace(/\n/g, '<br>')}</p>`;
      html += codeBlock(match[2].replace(/\n$/, ''), match[1]);
      cursor = fenced.lastIndex;
    }
    if (cursor < text.length) html += `<p>${formatMessageText(text.slice(cursor)).replace(/\n/g, '<br>')}</p>`;
    return `${html}</div>`;
  }
  if (looksLikeCode(text)) return codeBlock(text);
  return `<p>${formatMessageText(text).replace(/\n/g, '<br>')}</p>`;
}

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(value || '');
    showToast('Copied to clipboard');
  } catch { showToast('Clipboard access was not available'); }
}

function renderFiles(files) {
  const list = document.querySelector('#room-files');
  const countBadge = document.querySelector('#sidebar-files-count');
  const downloadAllButton = document.querySelector('#download-all-files-btn');
  latestRoomFiles = Array.isArray(files) ? files : [];
  const getFileTime = file => {
    const value = file.clientCreatedAt ?? file.uploadedAt ?? file.createdAt;
    if (value?.toMillis) return value.toMillis();
    if (value?.seconds) return Number(value.seconds) * 1000;
    return Number(value) || 0;
  };
  currentSharedFiles = latestRoomFiles.filter(file => {
    const path = String(file.filePath || '');
    return !cancelledUploadMessages.some(upload =>
      upload.type === 'uploading-folder' &&
      upload.status === 'cancelled' &&
      (!file.senderId || !upload.senderId || file.senderId === upload.senderId) &&
      upload.completedUploadPaths?.includes(path) &&
      getFileTime(file) <= Number(upload.cancelledAt || upload.clientCreatedAt || 0)
    );
  });
  if (countBadge) countBadge.textContent = currentSharedFiles.length;
  if (downloadAllButton && !isDownloadingAllFiles) {
    downloadAllButton.hidden = !currentSharedFiles.length;
    downloadAllButton.disabled = !currentSharedFiles.length;
    downloadAllButton.querySelector('span').textContent = 'Download all as ZIP';
    downloadAllButton.classList.remove('is-downloading');
    downloadAllButton.removeAttribute('aria-busy');
  }
  if (!list) return;
  const folderGroups = new Map();
  const standaloneFiles = [];
  currentSharedFiles.forEach(file => {
    const path = String(file.filePath || '');
    const separator = path.indexOf('/');
    if (separator > 0) {
      const folderName = path.slice(0, separator);
      if (!folderGroups.has(folderName)) folderGroups.set(folderName, []);
      folderGroups.get(folderName).push(file);
    } else {
      standaloneFiles.push(file);
    }
  });
  // Keep the end of a filename readable when it wraps on a narrow screen.
  const fileLabel = name => escapeHtml(name).replace(/[_-]/g, '$&<wbr>');
  const folderCards = [...folderGroups.entries()].map(([folderName, folderFiles]) => {
    const totalSize = folderFiles.reduce((total, file) => total + Number(file.fileSize || 0), 0);
    return `<button class="shared-file-card shared-folder-card" type="button" data-folder-name="${escapeHtml(folderName)}" data-download-key="sidebar-folder:${escapeHtml(folderName)}" aria-label="Download ${escapeHtml(folderName)} as ZIP"><span class="file-chip folder-chip"><i data-lucide="folder-open"></i></span><div><b title="${escapeHtml(folderName)}">${fileLabel(folderName)}</b><small>${folderFiles.length} file${folderFiles.length === 1 ? '' : 's'} · ${formatBytes(totalSize)}</small></div><i class="folder-download-icon" data-lucide="download"></i></button>`;
  });
  const fileCards = standaloneFiles.map(file => {
    const isImg = isImageFile(file.fileName, file.fileType) && !file.fileURL?.startsWith('chunked:');
    const ext = (file.fileName?.split('.').pop() || 'FILE').slice(0, 4).toUpperCase();
    const preview = isImg
      ? `<img class="file-preview" src="${file.fileURL}" alt="" loading="lazy" onload="this.classList.add('is-loaded')">`
      : file.fileType?.startsWith('video/') && file.fileURL && !file.fileURL.startsWith('chunked:')
        ? `<video class="file-preview" src="${file.fileURL}" muted preload="metadata"></video>`
        : file.fileType?.startsWith('audio/')
          ? '<span class="file-chip"><i data-lucide="music"></i></span>'
          : `<span class="file-chip">${ext}</span>`;
    return `<a class="shared-file-card" href="${file.fileURL || '#'}" data-filename="${escapeHtml(file.fileName)}" data-filetype="${escapeHtml(file.fileType || '')}" data-filesize="${Number(file.fileSize || 0)}" data-download-key="sidebar-file:${escapeHtml(file.id || file.fileName)}" target="_blank" rel="noopener" download="${escapeHtml(file.fileName)}">${preview}<div><b title="${escapeHtml(file.fileName)}">${fileLabel(file.fileName)}</b><small>${formatBytes(file.fileSize)}</small></div><i data-lucide="download"></i></a>`;
  });
  list.innerHTML = folderCards.concat(fileCards).join('') || '<div class="files-empty">No files shared yet</div>';
  window.lucide?.createIcons();
  restoreDownloadProgress(list);
  list.querySelectorAll('.shared-file-card').forEach(link => {
    link.addEventListener('click', event => {
      const folderName = link.dataset.folderName;
      if (folderName) {
          event.preventDefault();
          downloadFolderSharedFiles(folderName, link);
        return;
      }
      const fileName = link.dataset.filename || link.getAttribute('download') || '';
      const fileType = link.dataset.filetype || '';
      handleFileCardClick(event, link, fileName, fileType);
    });
  });
}

async function downloadFolderSharedFiles(folderName, downloadButton = null) {
  const files = currentSharedFiles.filter(file => String(file.filePath || '').startsWith(`${folderName}/`));
  if (!files.length) {
    downloadButton?.classList.remove('is-downloading');
    return;
  }
  if (downloadButton?.classList.contains('is-downloading') || activeDownloadProgress.has(downloadButton?.dataset.downloadKey)) return;
  downloadButton?.classList.add('is-downloading');
  updateDownloadProgress(downloadButton, null, 'Preparing download…');
  try {
    const usedNames = new Set();
    const entries = [];
    const totalBytes = files.reduce((total, file) => total + Number(file.fileSize || 0), 0);
    const hasAllSizes = files.every(file => Number(file.fileSize) > 0);
    let completedBytes = 0;
    for (const file of files) {
      const relativeName = String(file.filePath).slice(folderName.length + 1);
      const fileSize = Number(file.fileSize || 0);
      const blob = await getFileBlob(file, (loaded, total) => {
        const actualTotal = total || fileSize;
        const progress = hasAllSizes && totalBytes && actualTotal ? (completedBytes + Math.min(loaded, actualTotal)) / totalBytes * 100 : null;
        updateDownloadProgress(downloadButton, progress, 'Preparing download…');
      });
      entries.push({ name: uniqueZipName(relativeName || file.fileName, usedNames), bytes: new Uint8Array(await blob.arrayBuffer()) });
      completedBytes += fileSize || blob.size;
      updateDownloadProgress(downloadButton, hasAllSizes && totalBytes ? completedBytes / totalBytes * 100 : null, 'Preparing download…');
    }
    updateDownloadProgress(downloadButton, null, 'Creating ZIP…');
    const zipUrl = URL.createObjectURL(createZipBlob(entries));
    triggerBlobDownload(zipUrl, `${folderName}.zip`);
    setTimeout(() => URL.revokeObjectURL(zipUrl), 10000);
    finishDownloadProgress(downloadButton, 'Downloaded');
  } catch (error) {
    console.error('Folder download error:', error);
    finishDownloadProgress(downloadButton, 'Download failed');
  } finally {
    downloadButton?.classList.remove('is-downloading');
  }
}

function uniqueZipName(fileName, usedNames) {
  const safeName = String(fileName || 'download')
    .replace(/\\/g, '/')
    .split('/')
    .filter(part => part && part !== '.' && part !== '..')
    .map(part => part.replace(/[*?:"<>|]/g, '_'))
    .join('/') || 'download';
  if (!usedNames.has(safeName)) {
    usedNames.add(safeName);
    return safeName;
  }
  const slashIndex = safeName.lastIndexOf('/');
  const directory = slashIndex >= 0 ? safeName.slice(0, slashIndex + 1) : '';
  const baseName = slashIndex >= 0 ? safeName.slice(slashIndex + 1) : safeName;
  const dotIndex = baseName.lastIndexOf('.');
  const stem = directory + (dotIndex > 0 ? baseName.slice(0, dotIndex) : baseName);
  const extension = dotIndex > 0 ? baseName.slice(dotIndex) : '';
  let number = 2;
  let candidate = `${stem} (${number})${extension}`;
  while (usedNames.has(candidate)) candidate = `${stem} (${++number})${extension}`;
  usedNames.add(candidate);
  return candidate;
}

async function getFileBlob(file, onProgress = null) {
  const fileUrl = file.fileURL || '';
  const mimeType = getMimeType(file.fileName, file.fileType);
  if (fileUrl.startsWith('chunked:')) {
    const [, fileId] = fileUrl.split(':');
    return downloadChunkedFile(currentRoomCode, fileId, mimeType, file.fileName,
      (loaded, total) => onProgress?.(loaded, total || Number(file.fileSize || 0)));
  }
  if (fileUrl.startsWith('data:')) {
    const blob = dataUrlToBlob(fileUrl, mimeType);
    onProgress?.(blob.size, blob.size);
    return blob;
  }
  if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://')) {
    const response = await fetch(fileUrl);
    if (!response.ok) throw new Error(`Could not retrieve ${file.fileName || 'file'}`);
    const contentLength = Number(response.headers.get('content-length') || file.fileSize || 0);
    if (!response.body) {
      const blob = await response.blob();
      onProgress?.(blob.size, contentLength || blob.size);
      return blob;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, contentLength);
    }
    return new Blob(chunks, { type: response.headers.get('content-type') || mimeType });
  }
  throw new Error(`Unsupported file source for ${file.fileName || 'file'}`);
}

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
  }
  return (crc ^ -1) >>> 0;
}

function uint16(value) { return new Uint8Array([value & 255, (value >>> 8) & 255]); }
function uint32(value) { return new Uint8Array([value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255]); }

function createZipBlob(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, bytes } of entries) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(bytes);
    const localHeader = new Uint8Array([
      ...uint32(0x04034b50), ...uint16(20), ...uint16(0x0800), ...uint16(0),
      ...uint16(0), ...uint16(0), ...uint32(crc), ...uint32(bytes.length), ...uint32(bytes.length),
      ...uint16(nameBytes.length), ...uint16(0), ...nameBytes
    ]);
    localParts.push(localHeader, bytes);
    const centralHeader = new Uint8Array([
      ...uint32(0x02014b50), ...uint16(20), ...uint16(20), ...uint16(0x0800), ...uint16(0),
      ...uint16(0), ...uint16(0), ...uint32(crc), ...uint32(bytes.length), ...uint32(bytes.length),
      ...uint16(nameBytes.length), ...uint16(0), ...uint16(0), ...uint16(0), ...uint16(0),
      ...uint32(0), ...uint32(offset), ...nameBytes
    ]);
    centralParts.push(centralHeader);
    offset += localHeader.length + bytes.length;
  }
  const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
  const endRecord = new Uint8Array([
    ...uint32(0x06054b50), ...uint16(0), ...uint16(0), ...uint16(entries.length), ...uint16(entries.length),
    ...uint32(centralSize), ...uint32(offset), ...uint16(0)
  ]);
  return new Blob([...localParts, ...centralParts, endRecord], { type: 'application/zip' });
}

async function downloadAllSharedFiles() {
  const button = document.querySelector('#download-all-files-btn');
  const files = [...currentSharedFiles];
  if (!files.length || !button || button.classList.contains('is-downloading')) return;
  isDownloadingAllFiles = true;
  button.disabled = true;
  button.classList.add('is-downloading');
  button.setAttribute('aria-busy', 'true');
  updateDownloadProgress(button, null, 'Preparing download…');
  const label = button.querySelector('span');
  const usedNames = new Set();
  try {
    const entries = [];
    const totalBytes = files.reduce((total, file) => total + Number(file.fileSize || 0), 0);
    const hasAllSizes = files.every(file => Number(file.fileSize) > 0);
    let completedBytes = 0;
    for (let index = 0; index < files.length; index++) {
      label.textContent = `Preparing ${index + 1} of ${files.length}`;
      const fileSize = Number(files[index].fileSize || 0);
      const blob = await getFileBlob(files[index], (loaded, total) => {
        const actualTotal = total || fileSize;
        const progress = hasAllSizes && totalBytes && actualTotal ? (completedBytes + Math.min(loaded, actualTotal)) / totalBytes * 100 : null;
        updateDownloadProgress(button, progress, `Preparing ${index + 1} of ${files.length}`);
      });
      entries.push({ name: uniqueZipName(files[index].filePath || files[index].fileName, usedNames), bytes: new Uint8Array(await blob.arrayBuffer()) });
      completedBytes += fileSize || blob.size;
      updateDownloadProgress(button, hasAllSizes && totalBytes ? completedBytes / totalBytes * 100 : null, `Preparing ${index + 1} of ${files.length}`);
    }
    label.textContent = 'Creating ZIP…';
    updateDownloadProgress(button, null, 'Creating ZIP…');
    const zipUrl = URL.createObjectURL(createZipBlob(entries));
    triggerBlobDownload(zipUrl, `loopflow-room-${currentRoomCode || 'files'}.zip`);
    setTimeout(() => URL.revokeObjectURL(zipUrl), 10000);
    finishDownloadProgress(button, 'Downloaded');
  } catch (error) {
    console.error('Download all files error:', error);
    finishDownloadProgress(button, 'Download failed');
  } finally {
    isDownloadingAllFiles = false;
    button.hidden = !currentSharedFiles.length;
    button.disabled = !currentSharedFiles.length;
    button.classList.remove('is-downloading');
    button.removeAttribute('aria-busy');
    label.textContent = 'Download all as ZIP';
  }
}



function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
}

async function openCreateRoom(event) {
  const renderCreateRoomState = (state, content) => {
    modalContent.dataset.createRoomState = state;
    modalContent.innerHTML = content;
    window.lucide?.createIcons();
  };

  renderCreateRoomState('duration-selection', `<div class="room-create-start-screen"><div class="room-create-start-heading"><div class="eyebrow">CREATE A ROOM</div><h2 class="modal-title" id="modal-title">Choose how long it stays open.</h2><p class="modal-copy">Save your files before the room closes. Stored copies may remain.</p></div><div class="room-create-start-controls"><span class="room-setting-label">Room duration</span><div class="room-duration-chips" role="group" aria-label="Room duration"><button type="button" data-duration="10" aria-pressed="false">10 minutes</button><button type="button" class="is-selected" data-duration="30" aria-pressed="true">30 minutes</button><button type="button" data-duration="60" aria-pressed="false">1 hour</button><button type="button" data-duration="120" aria-pressed="false">2 hours</button></div><div class="modal-actions"><button class="button button-primary" id="create-room-confirm" type="button"><i data-lucide="plus"></i><span>Create room</span></button></div></div></div>`);
  modal?.querySelector('.room-modal')?.classList.add('room-create-flow');
  openModal();
  let lifetimeMinutes = 30;

  document.querySelector('.room-duration-chips')?.addEventListener('click', event => {
    const option = event.target.closest('[data-duration]');
    if (!option) return;
    lifetimeMinutes = Number(option.dataset.duration);
    document.querySelectorAll('.room-duration-chips button').forEach(chip => {
      chip.classList.toggle('is-selected', chip === option);
      chip.setAttribute('aria-pressed', String(chip === option));
    });
  });
  document.querySelector('#create-room-confirm')?.addEventListener('click', async buttonEvent => {
    const button = buttonEvent.currentTarget;
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = '<span class="button-spinner"></span><span>Creating room</span>';
    try {
      const hasLocal = await localBridgeAvailable();
      if (modal.hidden || !button.isConnected) return;
      if (hasLocal) {
        const localRoom = await createLocalRoomWithExpiry(lifetimeMinutes);
        if (modal.hidden || !button.isConnected) {
          await deleteLocalRoom(localRoom.roomId);
          return;
        }
        const localUrl = `http://${localRoom.address}:${localRoom.port}/chat?room=${localRoom.roomId}&mode=lan&creator=1`;
        location.assign(localUrl);
        return;
      }
      await loadCloud();
      if (modal.hidden || !button.isConnected) return;
      const code = cloud.makeRoomCode();
      const createdRoom = await cloud.createRoom(code, lifetimeMinutes);
      if (modal.hidden || !button.isConnected) {
        await cloud.deleteRoom(code);
        return;
      }
      const roomUrl = `${location.origin}${location.pathname.startsWith('/chat') ? '/chat' : location.pathname}?room=${code}`;
      const formattedCode = `${code.slice(0, 3)} ${code.slice(3)}`;
      renderCreateRoomState('room-created', `<div class="room-create-screen-enter"><div class="room-share-header"><div class="eyebrow">ROOM CREATED</div><h2 class="modal-title" id="modal-title">Share your room.</h2><p class="modal-copy"><span id="waiting-expiry" role="timer"></span></p></div><div class="room-share-layout"><div class="room-share-qr-column"><div class="qr-large-card create-room-qr" id="create-room-qr"></div></div><div class="room-share-details"><p class="create-room-code">Room <span class="room-code-digits">${escapeHtml(formattedCode)}</span></p><div class="create-room-waiting" role="status" aria-live="polite"><span class="create-room-pulse" aria-hidden="true"></span><span id="create-room-waiting">Ready to connect</span></div><div class="modal-actions"><button class="button button-primary" id="enter-created-room" type="button">Enter room now</button></div></div></div></div>`);
      focusDialog();
      const qr = document.querySelector('#create-room-qr');
      if (!window.QRCode) qr.textContent = 'Use the room code to join.';
      if (qr && window.QRCode) {
        new window.QRCode(qr, { text: roomUrl, width: 208, height: 208, colorDark: '#0f172a', colorLight: '#ffffff', correctLevel: window.QRCode.CorrectLevel.H });
        const image = qr.querySelector('img, canvas');
        if (image) { image.style.width = '100%'; image.style.height = '100%'; }
        addQrLogo(qr);
      }
      const expiry = createdRoom.expiresAt?.toMillis?.() ?? Date.now() + lifetimeMinutes * 60000;
      const waitingTimer = document.querySelector('#waiting-expiry');
      function endWaiting() {
        if (modal.hidden || !waitingTimer.isConnected) return;
        closeModal();
        showToast('This room has closed. Create another room to continue.');
      }
      function updateWaitingTime() {
        const seconds = Math.ceil((expiry - Date.now()) / 1000);
        if (seconds <= 0) return endWaiting();
        waitingTimer.textContent = 'Expires in ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      }
      waitingCountdown = setInterval(updateWaitingTime, 1000);
      updateWaitingTime();
      if (modal.hidden) return;
      const enterCreatedRoom = (participantJoined = false) => {
        if (modal.hidden || !waitingTimer.isConnected || createRoomEnterTimer) return;
        if (Date.now() >= expiry) return endWaiting();
        stopCreateRoomWatch?.();
        stopCreateRoomWatch = null;
        const screen = modalContent.querySelector('.room-create-screen-enter');
        const status = document.querySelector('#create-room-waiting');
        const enterButton = document.querySelector('#enter-created-room');
        if (status) status.textContent = participantJoined ? 'Someone joined. Taking you to the room…' : 'Opening your room…';
        status?.closest('.create-room-waiting')?.classList.add('is-connected');
        if (enterButton) {
          enterButton.disabled = true;
          enterButton.innerHTML = '<span class="button-spinner"></span><span>Opening room</span>';
        }
        screen?.classList.add('is-connecting');
        createRoomEnterTimer = window.setTimeout(() => {
          createRoomEnterTimer = null;
          if (modal.hidden) return;
          if (Date.now() >= expiry) return endWaiting();
          openChat(code, { creator: true });
          requestAnimationFrame(() => closeModal());
        }, participantJoined ? 1100 : 700);
      };
      document.querySelector('#enter-created-room')?.addEventListener('click', () => enterCreatedRoom(false));
      if (createdRoom.mode === 'firebase') {
        stopCreateRoomWatch = cloud.watchRoom(code, room => {
          if (!room || room.status !== 'active') return endWaiting();
          if ((Number(room.activeUsers) > 1 || (room.devices?.length || 0) > 1)) {
            enterCreatedRoom(true);
          }
        }, error => console.warn('Room join watcher failed:', error));
      } else {
        const waiting = document.querySelector('#create-room-waiting');
        if (waiting) waiting.textContent = 'Share the code, then enter the room when you are ready.';
      }
      window.lucide?.createIcons();
    } catch (error) {
      if (modal.hidden || !button.isConnected) return;
      console.error('Create room error:', error);
      showToast(roomErrorMessage(error, 'Could not create a room. Please try again.'));
      button.disabled = false;
      button.classList.remove('is-loading');
      button.innerHTML = '<i data-lucide="plus"></i><span>Create room</span>';
      window.lucide?.createIcons();
    }
  });
}

function openQrRoomConfirmation({ code, localOrigin }) {
  const formattedCode = code.slice(0, 3) + ' ' + code.slice(3);
  openModal('<div class="qr-room-found"><span class="qr-room-found-mark"><i data-lucide="scan-line"></i></span><div class="eyebrow">QR SCANNED</div><h2 class="modal-title" id="modal-title">Room found</h2><p class="modal-copy">Room <strong>' + escapeHtml(formattedCode) + '</strong> is ready. Would you like to join?</p><div class="modal-actions"><button class="button button-ghost" id="qr-room-cancel" type="button">Cancel</button><button class="button button-primary" id="qr-room-join" type="button">Join room</button></div></div>');
  if (localOrigin) {
    modalContent.querySelector('.modal-copy').textContent = 'Join room ' + formattedCode + ' on ' + localOrigin + '?';
  }
  modalContent.querySelector('#qr-room-cancel')?.addEventListener('click', () => openJoinRoom(code));
  modalContent.querySelector('#qr-room-join')?.addEventListener('click', event => {
    if (localOrigin) {
      location.assign(`${localOrigin}/chat?room=${code}&mode=lan`);
      return;
    }
    connectToRoom(code, event.currentTarget);
  });
  modalContent.querySelector('#qr-room-join')?.focus();
}

async function connectToRoom(code, button) {
  const idleContent = [...button.childNodes];
  if (code.length !== 6) { showToast('Enter all six digits or scan the QR code.'); return; }
  button.disabled = true;
  button.classList.add('is-loading');
  button.innerHTML = '<span class="button-spinner"></span><span>Connecting...</span>';
  try {
    let mode = 'firebase';
    const isCurrent = () => !modal.hidden && button.isConnected;
    stopQrScanner();
    const hasLocal = await localBridgeAvailable();
    if (!isCurrent()) return;
    if (hasLocal) {
      try {
        await joinLocalRoom(code, false);
        mode = 'lan';
      } catch {
        // A device with a LAN companion can also join a cloud room.
      }
    }
    if (!isCurrent()) return;
    if (mode === 'firebase') {
      await loadCloud();
      if (!isCurrent()) return;
      await cloud.joinRoom(code, { preview: true });
    }
    if (!isCurrent()) return;
    closeModal();
    openChat(code, { mode });
  } catch (error) {
    if (modal.hidden || !button.isConnected) return;
    button.disabled = false;
    button.classList.remove('is-loading');
    button.replaceChildren(...idleContent);
    showToast(roomErrorMessage(error, 'Could not join the room. Check the code and try again.'));
  }
}

function openJoinRoom(prefilledCode) {
  if (typeof prefilledCode !== 'string') prefilledCode = '';
  openModal(`<form id="join-form"><h2 class="modal-title" id="modal-title">Join a room</h2><p class="modal-copy">Scan the QR code or enter the six digits shown on your other device.</p><button class="button button-ghost button-small join-scan-trigger" id="scan-room-btn" type="button"><i data-lucide="scan-line"></i><span>Scan QR code</span></button><div class="join-scanner" id="join-scanner" hidden><div class="join-video-frame"><video id="join-qr-video" playsinline muted aria-label="QR code camera preview"></video><span class="join-scan-corner join-scan-corner-top-left"></span><span class="join-scan-corner join-scan-corner-top-right"></span><span class="join-scan-corner join-scan-corner-bottom-left"></span><span class="join-scan-corner join-scan-corner-bottom-right"></span></div><button class="button button-ghost button-small" id="stop-scan-btn" type="button">Stop camera</button></div><p class="join-scanner-status" id="join-scanner-status" role="status"></p><label class="join-code-label" for="join-code">Room code</label><input class="join-input" id="join-code" autocomplete="one-time-code" inputmode="numeric" placeholder="000 000" aria-label="Six digit room code"><div class="modal-actions" style="margin-top:22px"><button class="button button-primary" id="connect-room" type="submit"><span>Connect to room</span> <span>\u2192</span></button></div></form>`);
  const input = document.querySelector('#join-code');
  input.value = prefilledCode;
  input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 6); });
  document.querySelector('#scan-room-btn')?.addEventListener('click', startQrScanner);
  document.querySelector('#stop-scan-btn')?.addEventListener('click', stopQrScanner);
  document.querySelector('#join-form').addEventListener('submit', event => {
    event.preventDefault();
    const button = document.querySelector('#connect-room');
    if (!button.disabled) connectToRoom(input.value, button);
  });
}
function openChat(code, { creator = false, mode = lanMode ? 'lan' : 'firebase' } = {}) {
  isRoomHost = creator;

  if (landingView && chatView) {
    landingView.hidden = true;
    chatView.hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    try {
      history.pushState({ room: code }, '', mode === 'lan' ? `/chat?room=${code}&mode=lan${isRoomHost ? '&creator=1' : ''}` : chatUrl(code, isRoomHost));
    } catch {}
  } else if (!isChatPage) {
    location.assign(mode === 'lan' ? `${lanOrigin}/chat?room=${code}&mode=lan${isRoomHost ? '&creator=1' : ''}` : chatUrl(code, isRoomHost));
    return;
  }
  chatView.inert = false;
  currentRoomCode = code;
  currentConnectionMode = mode;
  const clearRoomButton = document.querySelector('#clear-room-btn');
  if (clearRoomButton) clearRoomButton.hidden = !isRoomHost;
  if (mode === 'firebase') {
    cloud.connectDirectRoom(code, isRoomHost, { onMessage: handleDirectMessage }).catch(() => {});
  }
  stopLocalRoom?.();
  stopMessages?.();
  stopFiles?.();
  stopRoomPresence?.();
  clearInterval(roomCountdownInterval);

  document.body.classList.add('in-chat');
  if (landingView) landingView.hidden = true;
  if (chatView) chatView.hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });

  selectRoomTab('chat');

  // Update URL state
  history.replaceState({ room: code }, '', mode === 'lan' ? `/chat?room=${code}&mode=lan${isRoomHost ? '&creator=1' : ''}` : chatUrl(code, isRoomHost));

  // Format code display
  const formattedCode = `${code.slice(0, 3)} ${code.slice(3)}`;
  document.querySelector('#chat-room-code-text').textContent = formattedCode;
  document.querySelector('#chat-sidebar-code').textContent = formattedCode;

  // Setup Sidebar QR
  const qrContainer = document.querySelector('#chat-qr-container');
  if (qrContainer && window.QRCode) {
    qrContainer.innerHTML = '';
    new window.QRCode(qrContainer, { text: `${location.origin}/chat?room=${code}${mode === 'lan' ? '&mode=lan' : ''}`, width: 256, height: 256, colorDark: '#0f172a', colorLight: '#ffffff', correctLevel: window.QRCode.CorrectLevel.H });
  } else if (qrContainer) {
    const share = qrContainer.closest('button');
    share.textContent = 'Share link';
    share.removeAttribute('aria-label');
    share.removeAttribute('title');
    share.classList.add('share-link');
  }

  // Setup Initial Loading States
  const messagesList = document.querySelector('#room-messages');
  if (messagesList) {
    messagesList.innerHTML = '<div class="message-skeletons"><span></span><span></span><span></span></div>';
  }

  const filesList = document.querySelector('#room-files');
  if (filesList) {
    filesList.innerHTML = '<div class="files-loading" role="status" aria-label="Loading shared files"><span class="button-spinner"></span></div>';
  }

  // Timer countdown
  let roomExpiresAt = Date.now() + 30 * 60 * 1000;
  const timerElements = [document.querySelector('#chat-timer'), document.querySelector('#sidebar-timer')];
  function updateTimerDisplay() {
    const roomTimeLeft = Math.max(0, Math.ceil((roomExpiresAt - Date.now()) / 1000));
    const mins = String(Math.floor(roomTimeLeft / 60)).padStart(2, '0');
    const secs = String(roomTimeLeft % 60).padStart(2, '0');
    timerElements.forEach(el => { if (el) el.textContent = `${mins}:${secs}`; });
    return roomTimeLeft;
  }
  function setRoomExpiry(value) {
    const timestamp = value?.toMillis ? value.toMillis() : Number(value);
    if (Number.isFinite(timestamp) && timestamp > Date.now()) roomExpiresAt = timestamp;
    updateTimerDisplay();
  }
  updateTimerDisplay();
  roomCountdownInterval = setInterval(() => {
    if (updateTimerDisplay() === 0) {
      clearInterval(roomCountdownInterval);
      showRoomDeletedNotice(true);
    }
  }, 1000);

  function updateDeviceCount(count = 1) {
    document.querySelector('#chat-devices-count').textContent = count + (count === 1 ? ' device connected' : ' devices connected');
    document.querySelector('#sidebar-device-count').textContent = count + ' connected';
  }

  if (mode === 'lan') {
    const updateLocalRoom = room => {
      if (currentRoomCode !== code) return;
      if (!room?.roomId || room.status === 'deleted' || Number(room.expiresAt) <= Date.now()) {
        showRoomDeletedNotice(room?.status !== 'deleted');
        return;
      }
      setRoomExpiry(room.expiresAt);
      renderMessages(room.messages || []);
      renderFiles(room.files || []);
      updateDeviceCount(room.activeUsers);
    };
    joinLocalRoom(code, !isRoomHost).then(room => {
      updateLocalRoom(room);
      if (currentRoomCode !== code) return;
      stopLocalRoom = watchLocalRoom(code, updateLocalRoom, () => {
        if (currentRoomCode === code) showRoomError('Lost the connection to this room. Check your network and try again.');
      }, () => {
        pendingCancellations.clear();
        if (!isRoomHost) showToast('Host cleared the room');
      });
    }).catch(error => {
      if (currentRoomCode === code) showRoomError(roomErrorMessage(error, 'Could not reach this room. Check your Wi-Fi and try again.'));
    });
  } else if (cloud.firebaseReady && cloud.db) {
    cloud.ensureAnonymousUser().then(user => {
      if (currentRoomCode !== code) return;
      if (!user) throw new Error('Could not sign in. Reload to try again.');
      window.loopFlowUserId = user.uid;
      stopMessages = cloud.onSnapshot(cloud.query(cloud.collection(cloud.db, 'rooms', code, 'messages'), cloud.orderBy('createdAt')), snapshot => {
        renderMessages(snapshot.docs.map(item => ({ id: item.id, ...item.data({ serverTimestamps: 'estimate' }) })));
      }, error => { void handleRoomListenerError(error, code, 'Messages stopped updating. Reload to reconnect.'); });

      stopFiles = cloud.onSnapshot(cloud.query(cloud.collection(cloud.db, 'rooms', code, 'files'), cloud.orderBy('uploadedAt', 'desc')), snapshot => {
        renderFiles(snapshot.docs.map(item => ({ id: item.id, ...item.data() })));
      }, error => { void handleRoomListenerError(error, code, 'Files stopped updating. Reload to reconnect.'); });

      stopRoomPresence = cloud.watchRoom(code, room => {
        if (!room) {
          if (currentRoomCode === code) {
            showRoomDeletedNotice();
          }
          return;
        }
        if (room.status !== 'active' || (room.expiresAt?.toMillis && room.expiresAt.toMillis() <= Date.now())) {
          if (currentRoomCode === code) showRoomDeletedNotice(room.status !== 'deleted');
          return;
        }
        if (room.ownerId) isRoomHost = room.ownerId === user.uid;
        const clearRoomButton = document.querySelector('#clear-room-btn');
        if (clearRoomButton) clearRoomButton.hidden = !isRoomHost;
        setRoomExpiry(room.expiresAt);
        updateDeviceCount(room.activeUsers);
      }, error => {
        if (currentRoomCode === code) showRoomError(roomErrorMessage(error, 'Could not load room details.'));
      });
    }).catch(error => showRoomError(roomErrorMessage(error, 'Could not connect.')));
  } else {
    renderMessages([]);
    renderFiles([]);
  }

  if (!compactRoom.matches && !touchInput.matches) composerMessageInput.focus();
  window.lucide?.createIcons();
}

async function leaveRoom() {
  const roomToLeave = currentRoomCode;
  const wasHost = isRoomHost;

  stopMessages?.();
  stopFiles?.();
  stopRoomPresence?.();
  stopLocalRoom?.();
  clearInterval(roomCountdownInterval);
  currentRoomCode = null;
  isRoomHost = false;
  cloud?.closeDirectRoom();

  chatView.inert = true;
  currentUploadController?.abort();
  try {
    if (wasHost) {
      showToast('Closing room…');
      if (currentConnectionMode === 'lan') await deleteLocalRoom(roomToLeave);
      else await cloud.deleteRoom(roomToLeave);
    } else if (currentConnectionMode === 'firebase') {
      await cloud.leaveRoomPresence(roomToLeave);
    }
  } catch {
    showRoomError('Could not close the room. Check your connection and try again.');
    return;
  }

  leaveRoomCleanup();
}

async function requestLeaveRoom() {
  if (!currentRoomCode) return;
  const confirmed = await confirmInModal({
    title: isRoomHost ? 'Leave and close this room?' : 'Leave this room?',
    message: isRoomHost
      ? 'Both devices will lose access to the chat. Stored copies may remain.'
      : 'You can rejoin later with the room code while the room is still open.',
    confirmLabel: isRoomHost ? 'Close room' : 'Leave room'
  });
  if (confirmed) await leaveRoom();
}

function showRoomDeletedNotice(expired = false) {
  if (currentRoomCode === null) return;
  stopMessages?.();
  stopFiles?.();
  stopRoomPresence?.();
  stopLocalRoom?.();
  clearInterval(roomCountdownInterval);
  currentRoomCode = null;
  isRoomHost = false;
  cloud?.closeDirectRoom();
  clearInterval(deletedRoomCountdownInterval);
  closeModal();
  currentUploadController?.abort();
  chatView.hidden = true;
  openModal('<div class="eyebrow">ROOM CLOSED</div><h2 class="modal-title">This room has closed.</h2><p class="modal-copy" id="deleted-room-countdown"></p><div class="modal-actions"><button class="button button-primary" id="deleted-room-home" type="button">Go to home</button></div>');
  if (expired) modalContent.querySelector('.modal-title').textContent = 'This room has expired.';
  modal?.querySelector('.room-modal')?.classList.add('room-closed-notice');
  let secondsRemaining = 10;
  const updateCountdown = () => {
    const label = document.querySelector('#deleted-room-countdown');
    if (label) label.textContent = `You will be redirected to home in ${secondsRemaining}…`;
  };
  updateCountdown();
  const goHome = () => {
    clearInterval(deletedRoomCountdownInterval);
    modal.querySelector('.room-modal').classList.remove('room-closed-notice');
    closeModal();
    leaveRoomCleanup();
  };
  document.querySelector('#deleted-room-home')?.addEventListener('click', goHome);
  deletedRoomCountdownInterval = window.setInterval(() => {
    secondsRemaining -= 1;
    if (secondsRemaining <= 0) {
      goHome();
      return;
    }
    updateCountdown();
  }, 1000);
}

function leaveRoomCleanup() {
  activeUploadMessage = null;
  activeUploadMessages = [];
  pendingCancellations.clear();
  cancelledUploadMessages = [];
  clearDirectFileMessages();
  document.body.classList.remove('in-chat');
  if (isChatPage) {
    location.assign(homeUrl());
  } else {
    if (chatView) chatView.hidden = true;
    if (landingView) landingView.hidden = false;
    history.pushState({}, '', location.pathname);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

// Refresh and tab close leave the host's room available until explicit
// closure or expiry. Guests release their slot when navigating away.
window.addEventListener('pagehide', () => {
  if (currentRoomCode && !isRoomHost && currentConnectionMode === 'firebase') {
    cloud.leaveRoomPresence(currentRoomCode).catch(() => {});
  }
});

document.querySelector('.simple-room-brand')?.addEventListener('click', event => {
  if (!currentRoomCode || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  requestLeaveRoom();
});

document.querySelectorAll('#chat-room-badge, #copy-sidebar-code').forEach(button => {
  button.addEventListener('click', async () => {
    if (!currentRoomCode) return;
    try {
      await navigator.clipboard.writeText(currentRoomCode);
      showToast('Room code copied');
    } catch {
      showToast('Copy unavailable. Room code ' + currentRoomCode);
    }
  });
});

// Leave Room Buttons (both in header and sidebar)
document.querySelectorAll('#leave-room-btn, #chat-header-leave-btn').forEach(btn => {
  btn.addEventListener('click', requestLeaveRoom);
});

document.querySelector('#download-all-files-btn')?.addEventListener('click', downloadAllSharedFiles);

const pasteButton = document.querySelector('#send-clipboard-btn');
pasteButton?.addEventListener('click', async () => {
  if (!uploadPickerMenu.hidden) {
    uploadPickerMenu.hidden = true;
    uploadMenuToggle.setAttribute('aria-expanded', 'false');
    uploadMenuToggle.focus({ preventScroll: true });
  }
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) return showToast('Clipboard is empty');
    const input = document.querySelector('#room-message');
    if (!input) return;
    input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new Event('input'));
    input.focus({ preventScroll: true });
  } catch {
    showToast(touchInput.matches ? 'Touch and hold the message box to paste.' : 'Paste directly into the message box.');
  }
});

async function clearRoomContent() {
  if (!isRoomHost || !currentRoomCode) return;
  try {
    currentUploadController?.abort();
    if (currentConnectionMode === 'lan') await clearLocalRoom(currentRoomCode);
    else await cloud.clearRoomData(currentRoomCode);
    
    // Notify participants via WebRTC for Firebase mode
    if (currentConnectionMode === 'firebase') {
      cloud.sendRoomCleared();
    }
    
    clearDirectFileMessages();
    latestRoomMessages = [];
    failedMessages.clear();
    pendingCancellations.clear();
    cancelledUploadMessages = [];
    renderFiles([]);
    activeUploadMessages = [];
    renderMessages([]);
    showToast('Room content cleared');
  } catch { showToast('Could not clear room content'); }
}

document.querySelector('#clear-room-btn')?.addEventListener('click', async () => {
  if (!isRoomHost || !currentRoomCode) return;
  const confirmed = await confirmInModal({
    title: 'Clear this room?',
    message: 'This clears the chat and file list for both devices. Stored copies may remain.',
    confirmLabel: 'Clear room'
  });
  if (confirmed) await clearRoomContent();
});

const composerMessageInput = document.querySelector('#room-message');
if (composerMessageInput) {
  const viewport = window.visualViewport;
  const messages = document.querySelector('#room-messages');
  // Keep the last message visible as a draft grows or the keyboard opens.
  // Preserve the reading position if the user has scrolled up.
  let followLatest = true;
  let listWidth = messages.clientWidth;
  let listHeight = messages.clientHeight;
  messages.addEventListener('scroll', () => {
    // Rewrapping on rotation can trigger a scroll before ResizeObserver runs.
    if (messages.clientWidth !== listWidth || messages.clientHeight !== listHeight) return;
    followLatest = messages.scrollHeight - messages.scrollTop - listHeight < 32;
  });
  new ResizeObserver(() => {
    listWidth = messages.clientWidth;
    listHeight = messages.clientHeight;
    if (listHeight && followLatest) messages.scrollTop = messages.scrollHeight;
  }).observe(messages);

  function fitDraft() {
    if (!composerMessageInput.clientWidth) return;
    const previousScroll = composerMessageInput.scrollTop;
    composerMessageInput.style.height = 'auto';
    composerMessageInput.style.height = composerMessageInput.scrollHeight + 'px';
    // Measuring at one row temporarily expands the conversation and can move
    // its scroll position even if the draft ends up the same height.
    if (followLatest) messages.scrollTop = messages.scrollHeight;
    composerMessageInput.scrollTop = composerMessageInput.selectionEnd === composerMessageInput.value.length
      ? composerMessageInput.scrollHeight : previousScroll;
  }

  function syncRoomViewport() {
    // Browser controls also shrink the visible area, even with the keyboard closed.
    // Keep the layout stable while the user pinch-zooms.
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
    const height = Math.floor(Math.min(window.innerHeight, viewport?.height ?? window.innerHeight));
    if (!height) return;
    document.body.style.setProperty('--chat-visual-height', height + 'px');
    document.body.style.setProperty('--chat-visual-top', (viewport?.offsetTop ?? 0) + 'px');

    // Only collapse extra controls when typing takes up a large part of the screen.
    const typing = document.activeElement === composerMessageInput || document.body.classList.contains('keyboard-open');
    const keyboard = typing && window.innerHeight - height > 80;
    document.body.classList.toggle('keyboard-open', keyboard);
    document.body.classList.toggle('short-keyboard', keyboard && height < 320);
    if (keyboard) {
      const lines = Math.max(1, Math.min(4, Math.floor(height / 125)));
      document.body.style.setProperty('--draft-max-height', (lines * 24) + 'px');
    } else {
      document.body.style.removeProperty('--draft-max-height');
    }
  }
  viewport?.addEventListener('resize', syncRoomViewport);
  viewport?.addEventListener('scroll', syncRoomViewport);
  window.addEventListener('resize', syncRoomViewport);
  window.addEventListener('pageshow', syncRoomViewport);
  composerMessageInput.addEventListener('focus', syncRoomViewport);
  composerMessageInput.addEventListener('blur', syncRoomViewport);
  syncRoomViewport();
  let draftWidth = 0;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width !== draftWidth) {
      draftWidth = entry.contentRect.width;
      fitDraft();
    } else if (composerMessageInput.selectionEnd === composerMessageInput.value.length) {
      composerMessageInput.scrollTop = composerMessageInput.scrollHeight;
    }
  }).observe(composerMessageInput.parentElement);

  composerMessageInput.addEventListener('input', fitDraft);
  composerMessageInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !touchInput.matches) {
      event.preventDefault();
      composerMessageInput.form.requestSubmit();
    }
  });
  document.querySelector('#send-msg-btn').addEventListener('mousedown', event => {
    if (document.activeElement === composerMessageInput) event.preventDefault();
  });
}

// Message Submit Handler
document.querySelector('#room-composer')?.addEventListener('submit', async event => {
  event.preventDefault();
  const messageInput = document.querySelector('#room-message');
  const content = messageInput.value.trim();
  if (!content || !currentRoomCode || document.querySelector('#send-msg-btn').disabled) return;
  messageInput.value = '';
  messageInput.style.height = 'auto';
  await sendMessage(content);
});

async function sendMessage(content, retryId) {
  const sendBtn = document.querySelector('#send-msg-btn');
  if (!currentRoomCode || sendBtn.disabled) return;
  const roomId = currentRoomCode;
  const clientCreatedAt = Date.now();

  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.classList.add('is-loading');
  }
  try {
    if (currentConnectionMode === 'lan') {
      await sendLocalMessage(currentRoomCode, content, getSenderName(), window.loopFlowUserId);
    } else {
      const user = await cloud.ensureAnonymousUser();
      if (currentRoomCode !== roomId) return;
      if (!user) throw new Error('Unable to connect. Retry your message.');
      await cloud.addDoc(cloud.collection(cloud.db, 'rooms', roomId, 'messages'), {
        roomId,
        senderId: user.uid,
        senderName: getSenderName(),
        type: 'text',
        content,
        createdAt: cloud.serverTimestamp(),
        clientCreatedAt
      });
    }
    if (retryId) {
      failedMessages.delete(retryId);
      renderMessages(latestRoomMessages);
    }
  } catch (error) {
    if (currentRoomCode !== roomId) return;
    const id = retryId || makeClientId();
    failedMessages.set(id, { id, type: 'failed', content, createdAt: clientCreatedAt });
    renderMessages(latestRoomMessages);
    showToast(roomErrorMessage(error, 'Message could not be sent'));
  } finally {
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.classList.remove('is-loading');
    }
    if (modal.hidden && !compactRoom.matches && !touchInput.matches) composerMessageInput.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const messagesList = document.querySelector('#room-messages');
      if (messagesList) messagesList.scrollTop = messagesList.scrollHeight;
    });
  }
}

// File Upload Handler
const uploadMenuToggle = document.querySelector('#upload-menu-toggle');
const uploadPickerMenu = document.querySelector('#upload-picker-menu');
function positionPasteButton() {
  if (!pasteButton) return;
  if (compactRoom.matches) uploadPickerMenu.append(pasteButton);
  else uploadMenuToggle.parentElement.after(pasteButton);
  pasteButton.classList.toggle('composer-icon-button', !compactRoom.matches);
}
positionPasteButton();
compactRoom.addEventListener('change', positionPasteButton);

uploadMenuToggle?.addEventListener('click', event => {
  event.stopPropagation();
  const isOpen = !uploadPickerMenu.hidden;
  uploadPickerMenu.hidden = isOpen;
  uploadMenuToggle.setAttribute('aria-expanded', String(!isOpen));
});

uploadPickerMenu?.addEventListener('click', event => {
  const choice = event.target.closest('[data-upload-choice]')?.dataset.uploadChoice;
  if (!choice) return;
  uploadPickerMenu.hidden = true;
  uploadMenuToggle?.setAttribute('aria-expanded', 'false');
  document.querySelector(choice === 'folder' ? '#room-folder' : '#room-file')?.click();
});

document.addEventListener('click', event => {
  if (!event.target.closest('.upload-picker')) {
    if (uploadPickerMenu) uploadPickerMenu.hidden = true;
    uploadMenuToggle?.setAttribute('aria-expanded', 'false');
  }
});

document.querySelector('#room-file')?.addEventListener('change', async event => {
  await uploadFiles(event.target.files);
  event.target.value = '';
});

document.querySelector('#room-folder')?.addEventListener('change', async event => {
  const files = Array.from(event.target.files || []);
  if (!files.length) {
    event.target.value = '';
    return;
  }
  await uploadFiles(files);
  event.target.value = '';
});

let awaitingUploadChoice = false;
let uploadShortcutTimer = null;
document.addEventListener('keydown', event => {
  const key = event.key.toLowerCase();
  if (key === 'escape' && (awaitingUploadChoice || uploadPickerMenu?.hidden === false)) {
    clearTimeout(uploadShortcutTimer);
    awaitingUploadChoice = false;
    uploadPickerMenu.hidden = true;
    uploadMenuToggle.setAttribute('aria-expanded', 'false');
    uploadMenuToggle.focus();
    event.stopImmediatePropagation();
    return;
  }
  if (currentRoomCode && !(modal && !modal.hidden) && event.ctrlKey && !event.altKey && !event.metaKey) {
    if (key === 'd' && isRoomHost) {
      event.preventDefault();
      event.stopImmediatePropagation();
      document.querySelector('#clear-room-btn')?.click();
      return;
    }
    if (key === 'l') {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestLeaveRoom();
      return;
    }
  }
  if (!currentRoomCode || modal && !modal.hidden) return;
  if (awaitingUploadChoice && !['control', 'meta', 'shift', 'alt'].includes(key)) {
    clearTimeout(uploadShortcutTimer);
    awaitingUploadChoice = false;
    event.preventDefault();
    event.stopImmediatePropagation();
    document.querySelector(key === 'f' ? '#room-folder' : '#room-file')?.click();
    return;
  }
  if (event.ctrlKey && !event.altKey && !event.metaKey && key === 'u') {
    event.preventDefault();
    event.stopImmediatePropagation();
    awaitingUploadChoice = true;
    clearTimeout(uploadShortcutTimer);
    uploadShortcutTimer = setTimeout(() => {
      if (!awaitingUploadChoice || !currentRoomCode) return;
      awaitingUploadChoice = false;
      document.querySelector('#room-file')?.click();
    }, 650);
    return;
  }
});

let currentUploadController = null;
let uploadCancelled = false;
let uploadSessionId = 0;
const pendingCancellations = new Map();
let cancelledUploadMessages = [];

async function markActiveUploadCancelled() {
  if (!activeUploadMessage) return;

  const cancelledMessage = {
    ...activeUploadMessage,
    status: 'cancelled',
    progress: activeUploadMessage.progress || 0,
    completedFiles: activeUploadMessage.completedFiles || 0,
    completedUploadFiles: [...(activeUploadMessage.completedUploadFiles || [])].map(file => ({
      filePath: file.filePath,
      ...(file.clientCreatedAt != null ? { clientCreatedAt: file.clientCreatedAt } : {}),
      ...(file.id != null ? { id: file.id } : {}),
      ...(file.createdAt != null ? { createdAt: file.createdAt } : {})
    })),
    completedUploadPaths: [...new Set([
      ...(activeUploadMessage.completedUploadFiles || []).map(file => file?.filePath),
      activeUploadMessage.currentFilePath
    ].filter(Boolean))],
    cancelledAt: Date.now(),
    cancelId: `cancel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    senderId: window.loopFlowUserId,
    senderName: getSenderName()
  };

  pendingCancellations.set(cancelledMessage.cancelId, cancelledMessage);
  activeUploadMessage = null;
  activeUploadMessages = [];
  uploadSessionId++;
  renderMessages(latestRoomMessages);

  // Store the cancellation record in the room timeline. Uploaded file objects
  // remain untouched; the path list only controls chat rendering.
  try {
    if (currentConnectionMode === 'lan') {
      await sendLocalMessage(currentRoomCode, '', cancelledMessage.senderName, cancelledMessage.senderId, cancelledMessage);
    } else if (cloud.firebaseReady && cloud.db && currentRoomCode) {
      const user = await cloud.ensureAnonymousUser();
      if (user) {
        const { id, ...record } = cancelledMessage;
        await cloud.addDoc(cloud.collection(cloud.db, 'rooms', currentRoomCode, 'messages'), {
          ...record,
          senderId: user.uid,
          roomId: currentRoomCode,
          createdAt: cloud.serverTimestamp(),
          clientCreatedAt: cancelledMessage.clientCreatedAt || Date.now()
        });
      }
    }
  } catch (error) {
    pendingCancellations.delete(cancelledMessage.cancelId);
    renderMessages(latestRoomMessages);
    showToast(roomErrorMessage(error, 'Canceled upload could not be saved'));
  }

}

function updateUploadProgressUI(progress) {
  if (uploadCancelled || !activeUploadMessage) return;

  const uploadId = activeUploadMessage.uploadId || 'active';
  const bubble = document.querySelector(`[data-upload-id="${uploadId}"]`);
  const timelinePercent = bubble?.querySelector(`[data-upload-percent="${uploadId}"]`);
  const timelineBar = bubble?.querySelector(`[data-upload-progress="${uploadId}"]`);
  if (!timelinePercent || !timelineBar) return;

  const safeProgress = Math.max(0, Math.min(100, Number(progress) || 0));

  timelinePercent.textContent = `${safeProgress}%`;
  timelineBar.style.width = `${safeProgress}%`;
  timelineBar.parentElement?.setAttribute('aria-valuenow', String(safeProgress));
}

function getFileIcon(fileName = '', fileType = '') {
  const mime = getMimeType(fileName, fileType);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'music';
  if (mime.includes('zip') || mime.includes('rar') || mime.includes('tar') || mime.includes('7z') || mime.includes('compressed')) return 'archive';
  if (mime.includes('pdf') || mime.includes('word') || mime.includes('document') || mime.includes('text')) return 'file-text';
  return 'file';
}

async function uploadFiles(files) {
  if (!currentRoomCode || !files || files.length === 0) return;
  if (currentUploadController) return showToast('An upload is in progress. Finish or cancel it before adding more files.');

  const uploadFilesList = Array.from(files);
  if (uploadFilesList.some(file => file.size > MAX_FILE_SIZE)) return showToast(FILE_LIMIT_MESSAGE);
  const firstRelativePath = uploadFilesList.find(file => file.webkitRelativePath)?.webkitRelativePath || '';
  const folderName = firstRelativePath.split('/')[0] || '';
  const folderBatch = Boolean(folderName) && uploadFilesList.every(file => file.webkitRelativePath?.startsWith(`${folderName}/`));
  const totalBytes = uploadFilesList.reduce((total, file) => total + Number(file.size || 0), 0);

  const controller = new AbortController();
  currentUploadController = controller;
  const signal = controller.signal;
  uploadCancelled = false;
  const sessionId = ++uploadSessionId;

  let completedBytes = 0;
  let completedFiles = 0;

  const firstFile = uploadFilesList[0];
  const createdAt = Date.now();
  activeUploadMessage = folderBatch
    ? { type: 'uploading-folder', folderName, progress: 0, completedFiles: 0, totalFiles: uploadFilesList.length, completedUploadFiles: [], createdAt, clientCreatedAt: createdAt }
    : { type: 'uploading', fileName: firstFile.webkitRelativePath || firstFile.name, icon: getFileIcon(firstFile.name, firstFile.type), progress: 0, createdAt, clientCreatedAt: createdAt };
  activeUploadMessages = folderBatch
    ? [activeUploadMessage]
    : uploadFilesList.map((file, index) => ({
        type: 'uploading',
        fileName: file.webkitRelativePath || file.name,
        icon: getFileIcon(file.name, file.type),
        progress: 0,
        status: index === 0 ? 'uploading' : 'queued',
        uploadId: `upload-${sessionId}-${index}`,
        createdAt: createdAt + index,
        clientCreatedAt: createdAt + index
      }));
  if (!folderBatch) activeUploadMessage = activeUploadMessages[0];
  renderMessages(latestRoomMessages);

  try {
    for (let fileIndex = 0; fileIndex < uploadFilesList.length; fileIndex++) {
      const file = uploadFilesList[fileIndex];
      if (signal.aborted || uploadCancelled || sessionId !== uploadSessionId) break;

      const clientCreatedAt = Date.now();
      if (folderBatch && activeUploadMessage) {
        activeUploadMessage.currentFilePath = file.webkitRelativePath || file.name;
      } else if (!folderBatch) {
        activeUploadMessage = activeUploadMessages[fileIndex];
        activeUploadMessage.status = 'uploading';
        renderMessages(latestRoomMessages);
      }
      const onProgress = progress => {
        if (signal.aborted || uploadCancelled || sessionId !== uploadSessionId || !activeUploadMessage) return;

        const fileProgress = Math.max(0, Math.min(100, Number(progress) || 0));
        const overallProgress = folderBatch
          ? (totalBytes
              ? Math.round(((completedBytes + Number(file.size || 0) * fileProgress / 100) / totalBytes) * 100)
              : Math.round(((completedFiles + fileProgress / 100) / uploadFilesList.length) * 100))
          : fileProgress;

        // The last byte can arrive before the room metadata is saved.
        activeUploadMessage.progress = Math.min(99, overallProgress);
        if (folderBatch) activeUploadMessage.completedFiles = completedFiles;
        updateUploadProgressUI(activeUploadMessage.progress);
      };

      const upload = currentConnectionMode === 'lan'
        ? uploadLocalFile(currentRoomCode, file, window.loopFlowUserId, getSenderName(), onProgress, signal)
        : cloud.uploadRoomFile(currentRoomCode, file, onProgress, signal, window.loopFlowUserId, getSenderName(), clientCreatedAt);

      let uploadResult;
      try {
        uploadResult = await upload;
      } catch (error) {
        if (error?.name === 'AbortError' || signal.aborted || uploadCancelled) break;
        throw error;
      }

      if (signal.aborted || uploadCancelled || sessionId !== uploadSessionId) break;

      completedBytes += Number(file.size || 0);
      completedFiles++;
      if (!folderBatch && activeUploadMessage) {
        activeUploadMessage.status = 'completed';
        activeUploadMessage.progress = 100;
        renderMessages(latestRoomMessages);
      }
      if (folderBatch) {
        const uploadedMessage = currentConnectionMode === 'lan'
          ? uploadResult?.messages?.find(message => message.type === 'file' && message.filePath === (file.webkitRelativePath || file.name))
          : null;
        activeUploadMessage.completedUploadFiles.push({
          filePath: file.webkitRelativePath || file.name,
          clientCreatedAt,
          id: uploadedMessage?.id,
          createdAt: uploadedMessage?.createdAt
        });
        activeUploadMessage.completedFiles = completedFiles;
        activeUploadMessage.progress = totalBytes
          ? Math.round((completedBytes / totalBytes) * 100)
          : Math.round((completedFiles / uploadFilesList.length) * 100);
        if (completedFiles < uploadFilesList.length) activeUploadMessage.progress = Math.min(99, activeUploadMessage.progress);
        updateUploadProgressUI(activeUploadMessage.progress);
      }

    }

    if (uploadCancelled || signal.aborted || sessionId !== uploadSessionId) {
      return;
    }
  } catch (error) {
    if (error?.name !== 'AbortError' && !signal.aborted && !uploadCancelled) {
      showToast(roomErrorMessage(error, 'File upload failed'));
    }
  } finally {
    if (sessionId === uploadSessionId) {
      const completedPaths = activeUploadMessages
        .filter(message => message.status === 'completed')
        .map(message => message.fileName)
        .filter(Boolean);
      if (completedPaths.length && !uploadCancelled) recentlyCompletedUploadPaths = new Set(completedPaths);
      currentUploadController = null;
      activeUploadMessage = null;
      activeUploadMessages = [];
      uploadCancelled = false;
      renderMessages(latestRoomMessages);
    }
  }
}

let dragCounter = 0;

function isFileDragEvent(event) {
  if (!event.dataTransfer?.types) return false;
  return Array.from(event.dataTransfer.types).includes('Files');
}

function showDropOverlay() {
  const overlay = document.querySelector('#drop-overlay');
  if (overlay) {
    overlay.hidden = false;
    overlay.classList.add('is-active');
  }
}

function hideDropOverlay() {
  dragCounter = 0;
  const overlay = document.querySelector('#drop-overlay');
  if (overlay) {
    overlay.classList.remove('is-active');
    overlay.hidden = true;
  }
}

document.addEventListener('dragenter', event => {
  if (!currentRoomCode || (chatView && chatView.hidden)) return;
  if (!isFileDragEvent(event)) return;
  event.preventDefault();
  dragCounter++;
  if (dragCounter === 1) {
    showDropOverlay();
  }
});

document.addEventListener('dragover', event => {
  if (!currentRoomCode || (chatView && chatView.hidden)) return;
  if (!isFileDragEvent(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});

document.addEventListener('dragleave', event => {
  if (!currentRoomCode) return;
  event.preventDefault();
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) {
    hideDropOverlay();
  }
});

document.addEventListener('drop', async event => {
  if (!currentRoomCode) return;
  event.preventDefault();
  hideDropOverlay();

  if (event.dataTransfer?.items?.length) {
    const droppedFiles = await collectDroppedFiles(event.dataTransfer.items);
    if (droppedFiles.length) await uploadFiles(droppedFiles);
  } else if (event.dataTransfer?.files?.length) {
    await uploadFiles(event.dataTransfer.files);
  }
});

function readDirectoryEntries(directoryReader) {
  return new Promise((resolve, reject) => {
    const entries = [];
    const readBatch = () => directoryReader.readEntries(batch => {
      if (!batch.length) return resolve(entries);
      entries.push(...batch);
      readBatch();
    }, reject);
    readBatch();
  });
}

function readDroppedFile(fileEntry, relativePath) {
  return new Promise((resolve, reject) => fileEntry.file(file => {
    Object.defineProperty(file, 'webkitRelativePath', { value: relativePath, configurable: true });
    resolve(file);
  }, reject));
}

async function walkDroppedEntry(entry, parentPath = '') {
  const currentPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
  if (entry.isFile) return [await readDroppedFile(entry, currentPath)];
  if (!entry.isDirectory) return [];
  const children = await readDirectoryEntries(entry.createReader());
  const files = [];
  for (const child of children) files.push(...await walkDroppedEntry(child, currentPath));
  return files;
}

async function collectDroppedFiles(items) {
  const entries = Array.from(items).map(item => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return Array.from(items).map(item => item.getAsFile?.()).filter(Boolean);
  const files = [];
  for (const entry of entries) files.push(...await walkDroppedEntry(entry));
  return files;
}

const roomTabs = [...document.querySelectorAll('.chat-mobile-tabs .tab-btn')];

function selectRoomTab(name) {
  for (const tab of roomTabs) {
    const selected = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    tab.classList.toggle('active', selected);
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    if (!panel) continue;
    panel.classList.toggle('active', selected);
    if (compactRoom.matches) {
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tab.id);
    } else {
      panel.removeAttribute('role');
      panel.removeAttribute('aria-labelledby');
    }
  }
  const messages = document.querySelector('#room-messages');
  if (messages?.dataset.unread && (name === 'chat' || !compactRoom.matches)) {
    requestAnimationFrame(() => {
      messages.scrollTop = messages.scrollHeight;
      delete messages.dataset.unread;
    });
  }
}

roomTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectRoomTab(tab.dataset.tab));
  tab.addEventListener('keydown', event => {
    const next = { Home: 0, End: 1, ArrowLeft: 1 - index, ArrowRight: 1 - index }[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    roomTabs[next].focus();
    selectRoomTab(roomTabs[next].dataset.tab);
  });
});
compactRoom.addEventListener('change', () => selectRoomTab('chat'));

// Event Listeners
document.querySelector('.home-help-toggle')?.addEventListener('click', event => {
  const toggle = event.currentTarget;
  const opening = toggle.getAttribute('aria-expanded') !== 'true';
  toggle.setAttribute('aria-expanded', String(opening));
  if (opening) document.getElementById(toggle.getAttribute('aria-controls')).scrollIntoView({ block: 'nearest' });
});
document.querySelectorAll('[data-action="create"]').forEach(button => button.addEventListener('click', openCreateRoom));
document.querySelectorAll('[data-action="join"]').forEach(button => button.addEventListener('click', openJoinRoom));
document.querySelector('#modal-close')?.addEventListener('click', closeModal);
modal?.addEventListener('click', event => { if (event.target === modal) closeModal(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModal(); });

// Theme toggle
const savedTheme = localStorage.getItem('loopflow_theme');
if (savedTheme === 'dark') document.documentElement.classList.add('dark');

document.querySelectorAll('#theme-toggle, #chat-theme-toggle').forEach(btn => {
  btn.setAttribute('aria-pressed', String(document.documentElement.classList.contains('dark')));
  btn.addEventListener('click', () => {
    const isDark = document.documentElement.classList.toggle('dark');
    btn.setAttribute('aria-pressed', String(isDark));
    localStorage.setItem('loopflow_theme', isDark ? 'dark' : 'light');
  });
});

function showRoomError(message) {
  stopLocalRoom?.();
  stopMessages?.();
  stopFiles?.();
  stopRoomPresence?.();
  clearInterval(roomCountdownInterval);
  cloud?.closeDirectRoom();
  currentRoomCode = null;
  isRoomHost = false;
  closeModal();
  chatView.inert = false;
  chatView.innerHTML = `<section class="room-empty" role="alert">
    <b>${escapeHtml(message)}</b>
    <a class="button button-primary" href="${homeUrl()}">Return home</a>
    <button class="button button-outline" id="retry-room">Try again</button>
  </section>`;
  document.querySelector('#retry-room').onclick = () => location.reload();
}

async function startRoom() {
  const params = new URLSearchParams(location.search);
  const code = params.get('room')?.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code || '')) {
    if (isChatPage) location.replace(homeUrl());
    else if (params.has('room')) openJoinRoom();
    return;
  }
  if (!isChatPage) {
    location.replace(chatUrl(code) + (lanMode ? '&mode=lan' : ''));
    return;
  }
  const creator = params.get('creator') === '1';
  try {
    if (!lanMode) {
      await loadCloud();
      const joined = await cloud.joinRoom(code);
      const owner = joined?.room?.ownerId;
      const isOwner = owner ? owner === (await cloud.ensureAnonymousUser())?.uid : creator;
      openChat(code, { creator: isOwner });
    } else {
      openChat(code, { creator });
    }
  } catch (error) {
    showRoomError(roomErrorMessage(error, 'Could not join the room. Check the code and try again.'));
  }
}
void startRoom();
