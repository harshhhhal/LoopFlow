<div align="center">

# 🔄 LoopFlow

### Move text, links, and files between devices—then forget the room.

[![Live Demo](https://img.shields.io/badge/🌐_Live_Demo-loopfloww.vercel.app-4285F4?style=for-the-badge)](https://loopfloww.vercel.app/)
[![Firebase](https://img.shields.io/badge/Firebase-Cloud-FFCA28?style=flat-square&logo=firebase&logoColor=black)](https://firebase.google.com/)
[![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

**No accounts • No tracking • Temporary rooms • QR code sharing**

[✨ Features](#-features) • [🚀 Quick Start](#-quick-start) • [📖 Documentation](#-how-it-works) • [🛠️ Setup](#-deployment-options) • [❓ FAQ](#-faq)

</div>

---

## Project layout

The repository keeps deployable browser files in `public/`, browser modules in `public/js/`, styles in `public/css/`, and images/icons in `public/assets/`. Firebase rules, indexes, hosting configuration, and Vercel configuration remain at the root because their CLIs expect those locations.

## ✨ Features

```mermaid
flowchart LR
    A[📱 Create a room] --> B[📷 Scan QR or enter code]
    B --> C[📤 Share content]
    C --> D[⏱️ Room auto-expires]
    style A fill:#e3f2fd
    style B fill:#f3e5f5
    style C fill:#e8f5e9
    style D fill:#fff3e0
```

### 🎯 Core Features

- **🔒 No Account Required** - Start sharing instantly without sign-ups
- **📦 File & Folder Support** - Transfer files up to 50 MiB per file
- **📊 Transfer Progress** - Real-time upload/download progress tracking
- **⏱️ Flexible Room Lifetimes** - Choose from 10 minutes to 2 hours
- **📱 QR Code Sharing** - Instantly join rooms by scanning QR codes
- **🔢 Six-Digit Codes** - Simple manual room codes as an alternative
- **💾 Batch Downloads** - Download all room content as a single ZIP file
- **📲 PWA Support** - Install as a standalone app on mobile/desktop
- **🎨 Clean Interface** - Simple, intuitive design that gets out of your way

### 🔐 Privacy & Security

- **Temporary by design** - Rooms auto-delete after expiration
- **Minimal data collection** - No tracking, no analytics, no user profiles

---

## 🚀 Quick Start

Visit **[loopfloww.vercel.app](https://loopfloww.vercel.app/)** and start sharing immediately.

---

## 📖 How It Works

### The Simple Flow

1. **Create a Room** - One device creates a temporary room with a unique six-digit code
2. **Share the Code** - Display a QR code or manually share the six-digit code
3. **Join & Transfer** - Other device(s) join and start sharing content
4. **Auto-Cleanup** - Room expires and all data is deleted automatically

### Web Connections

| Mode | Use Case | Data Storage | Speed | Setup Required |
|------|----------|--------------|-------|----------------|
| **🌐 Firebase** | Internet/Different networks | Cloud Firestore | Fast | Firebase project setup |
| **🔗 WebRTC** | Direct peer-to-peer | Client devices | Variable | Automatic fallback |

---

## 🛠️ Deployment Options

### Firebase (Internet Rooms)

**Best for:** Sharing across different networks or locations

#### Initial Setup

1. **Create a Firebase project** at [console.firebase.google.com](https://console.firebase.google.com/)

2. **Enable required services:**
   - ✅ Authentication → Anonymous Authentication
   - ✅ Firestore Database → Create database
   - ✅ Storage → Create storage bucket

3. **Configure the app:**
   
   Add your Firebase config to `firebase.js`:
   ```javascript
   const firebaseConfig = {
     apiKey: "YOUR_API_KEY",
     authDomain: "YOUR_PROJECT.firebaseapp.com",
     projectId: "YOUR_PROJECT_ID",
     storageBucket: "YOUR_PROJECT.appspot.com",
     messagingSenderId: "YOUR_SENDER_ID",
     appId: "YOUR_APP_ID"
   };
   ```

4. **Update security rules:**
   
   Review the admin email allowlist in `firestore.rules` and deploy the checked-in rules before enabling the contact form.

5. **Fix CORS for Storage (if needed):**
   ```bash
   gcloud storage buckets update gs://YOUR_BUCKET_NAME --cors-file=cors.json
   ```
   
   **Security note:** Update `cors.json` with your actual domain before production use.

#### Deployment

**Option A: Firebase Hosting**
```bash
# Install Firebase CLI
npm install -g firebase-tools

# Login
firebase login

# Deploy hosting
firebase deploy --only hosting

# Deploy database rules
firebase deploy --only firestore:rules,storage
```

### Admin Dashboard

The private dashboard is available at `/admin` and does not require Cloud Functions or the Blaze plan. Enable **Google** under Firebase Authentication → Sign-in method, add the deployed domain to Authorized domains, and deploy the Firestore rules and indexes:

```bash
firebase deploy --only firestore:rules,firestore:indexes
```

Only verified Google accounts matching the allowlist in `firestore.rules` can query metrics. The dashboard estimates unique users from retained room owners and accounts first seen by the app, and counts file records, text messages, and room records still present in Firestore for today, the last 7 days, the last 30 days, or the last 365 days. Counts use UTC calendar days. Since rooms and their contents can be deleted, this does not provide complete historical totals; older deleted activity cannot be recovered.

**Option B: Vercel**
```bash
# Install Vercel CLI
npm install -g vercel

# Deploy
vercel

# Or deploy via GitHub integration
```

**Option C: Any Static Host**

Upload all files to your hosting provider. Ensure:
- `/chat` route rewrites to `/chat.html`
- HTTPS is enabled
- Your domain is added to Firebase authorized domains

> Both devices must use the same deployed app and Firebase project to share a room.

### Contact inbox and automatic email replies

Visitors can use `/help#contact` without creating an account. In **Admin → Inbox**, expand a message, type your response and select **Send reply**. The Vercel function at `api/contact-reply.mjs` sends one plain-text reply to the address stored with that submission. It uses the signed-in admin’s [Firebase ID token](https://firebase.google.com/docs/firestore/use-rest-api) to access Firestore.

1. Enable Anonymous and Google authentication for the Firebase project used by `public/js/firebase.js`. Check the authorized domains and the admin allowlist. For the current project, run `firebase deploy --project loopflow-37120 --only firestore:rules`.
2. Choose a Gmail account for support. Recipients will see its address and any follow-up emails will arrive in that Gmail inbox. Enable [2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification). Open [App passwords](https://myaccount.google.com/apppasswords), enter `LoopFlow` and select **Create**. Some Google accounts [restrict app passwords](https://support.google.com/accounts/answer/185833).
3. Open **Vercel → LoopFlow → Settings → Environment Variables**. For Production, set `GMAIL_USER` to the full `@gmail.com` address and save the generated 16-character `GMAIL_APP_PASSWORD` as a secret. Never use your normal Google password or put credentials in Git, chat or `public/`. If using a different Firebase project, set `LOOPFLOW_FIREBASE_PROJECT` to its project ID.
4. Deploy from the repository root to Vercel so the function, package files and `public/` are included. [Redeploy after changing the environment variables](https://vercel.com/docs/environment-variables/managing-environment-variables). Submit a test message with an address you control, reply in the admin inbox and check the recipient mailbox.

This setup works with the Firebase Spark plan. Vercel runs Nodemailer over Gmail SMTP. No custom domain, Firebase extension or Firebase Functions deployment is required.

**Replied** means Gmail accepted the message or an admin verified it in Sent. For **Failed**, fix the cause and retry the saved reply. For **Unconfirmed**, check Gmail’s Sent folder. If the message is there, choose **Mark as sent**. Otherwise wait at least one minute before retrying to avoid duplicate emails.

The inbox stores email, topic, message, reply and delivery metadata separately from rooms. Room expiry leaves this data intact. Remove old submissions in Firestore according to your retention policy. The form limits submissions to one per Firebase user per minute.

To test access rules and replies locally with simulated Gmail, run `npm ci` from the repository root, then `firebase emulators:exec --project demo-loopflow --only firestore "node --test tests/contact-emulator.test.mjs"`.

---

## 🔐 Security Considerations

### ⚠️ Important Security Notes

1. **Room Codes Are Not Passwords**
   - Six-digit codes are convenience features, not security controls
   - Anyone with the code can access the room
   - Use rooms only for temporary, non-sensitive data

2. **Data Encryption**
   - ❌ Firebase data is **NOT end-to-end encrypted**
   - ✅ HTTPS encrypts data in transit (on hosted versions)

3. **Firebase Rules**
   - Deploy [firestore.rules](firestore.rules) with the app. Keep reads of `contactRequests` restricted to verified Google admins.
   - ✅ Configure automatic cleanup for expired rooms

4. **Data Lifetime**
   - Firebase: Requires manual cleanup configuration
   - Consider Cloud Functions for automatic deletion

---

## 🏗️ Project Structure

### 📂 Core Files

```
LoopFlow/
├── 🌐 Web Pages
│   ├── index.html          # Landing page (create/join room)
│   ├── chat.html           # Room interface (send/receive)
│   ├── help.html           # Help, FAQ and contact form
│   └── styles.css          # Global styles
│
├── ⚙️ Application Logic
│   ├── app.js              # Main app controller
│   ├── room.js             # Room management (Firebase)
│   ├── chat.js             # Chat/message handling
│   ├── storage.js          # File upload/download (Firebase)
│   ├── webrtc.js           # WebRTC peer connections
│   └── utils.js            # Helper functions
│
├── ☁️ Firebase
│   ├── firebase.js         # Firebase initialization
│   ├── firebase.json       # Firebase hosting config
│   ├── firestore.rules     # Database security rules
│   ├── storage.rules       # Storage security rules
│   └── cors.json           # Storage CORS policy
│
├── 📱 PWA
│   ├── manifest.json       # App manifest
│   ├── service-worker.js   # App shell caching and downloads
│   └── favicon.svg         # App icon
│
└── 🚀 Deployment
    ├── vercel.json         # Vercel configuration
    └── robots.txt          # SEO configuration
```

### 🔑 Key Components

| Component | Purpose | Dependencies |
|-----------|---------|--------------|
| **app.js** | UI coordination | room.js, storage.js, webrtc.js |
| **room.js** | Firebase room operations | firebase.js, Firestore SDK |
| **storage.js** | File handling for Firebase | Firebase Storage SDK |
| **webrtc.js** | Direct peer connections | WebRTC API |

## Need help?

- **Firebase room won’t open:** Check Anonymous Authentication, authorized domains, and Firestore rules.
- **Upload fails:** Check Storage setup, rules, and bucket CORS. Firebase may use a Firestore fallback, subject to its rules and quotas.

---

## ❓ FAQ

<details>
<summary><strong>What's the maximum file size?</strong></summary>

50 MiB per file.

</details>

<details>
<summary><strong>Are my files stored permanently?</strong></summary>

Rooms expire after 10 minutes to 2 hours. Deleting stored data after expiry requires cleanup in Firebase.

</details>

<details>
<summary><strong>Can I share with more than 2 devices?</strong></summary>

Yes! Multiple devices can join the same room using the six-digit code. All participants can send and receive.

</details>

<details>
<summary><strong>Do I need to create an account?</strong></summary>

No accounts required. Firebase uses anonymous authentication behind the scenes, but you never sign up or log in.

</details>

<details>
<summary><strong>Which browsers are supported?</strong></summary>

Modern browsers with JavaScript enabled:
- ✅ Chrome/Edge 90+
- ✅ Firefox 88+
- ✅ Safari 14+
- ✅ Mobile browsers (iOS Safari, Chrome Android)

</details>

<details>
<summary><strong>Can I self-host this?</strong></summary>

Yes. Configure your own Firebase project and deploy the `public/` directory to a static host that supports the route rewrites above.

</details>

---

## 🔧 Advanced Troubleshooting

### Firebase Room Won't Open

**Symptoms:** Infinite loading, "Room not found", or connection errors

**Solutions:**
1. ✅ Enable **Anonymous Authentication** in Firebase Console
2. ✅ Add your domain to Firebase **Authorized Domains**
3. ✅ Check Firestore **security rules**
4. ✅ Verify `firebase.js` has correct project configuration

---

### File Upload Fails

- ✅ Check file is under 50 MiB
- ✅ Enable Storage in Firebase Console
- ✅ Apply CORS: `gcloud storage buckets update gs://YOUR_BUCKET --cors-file=cors.json`

---

## 🛠️ Technology Stack

- **Frontend:** Vanilla JavaScript (ES6+), HTML5, CSS3
- **Backend:** Firebase (Firestore, Storage, Authentication)
- **Real-time:** Firestore listeners and WebRTC
- **PWA:** Service Workers, Web App Manifest

---

## 🤝 Contributing

Contributions welcome! Bug fixes, features, or documentation improvements.

### Ideas for Contributions

- 🌍 Internationalization support
- 🎨 Theme customization
- 📊 Enhanced file preview
- 🔔 Desktop notifications
- ♿ Accessibility improvements

---

## 📄 License

MIT License - see [LICENSE](LICENSE) for details.

---

## 👤 Author

**Harshal** ([@harshhhhal](https://github.com/harshhhhal))

---

<div align="center">

**⭐ Star this repo if you find it useful!**

Made with ❤️ by developers, for developers

[🔝 Back to top](#-loopflow)

</div>

