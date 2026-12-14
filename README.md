# NEXORA — MERN real-time messaging starter

NEXORA is a WhatsApp-inspired messaging application starter built with React, Node.js, Express, MongoDB, Socket.IO and JWT. It includes a dark responsive UI, email OTP authentication, profile pictures, direct conversations, group creation, real-time text and image messages, one-to-one and small-group audio/video calls with persistent call history, read receipts, message notifications, typing indicators and online presence.

## Requirements
- Node.js 18 or newer
- MongoDB local instance or MongoDB Atlas connection string
- SMTP credentials to deliver email OTPs

## Run locally

1. Open a terminal in the `nexora` folder.
2. Install the root helper and both apps:

```bash
npm install
npm run install:all
```

3. Copy `server/.env.example` to `server/.env` and configure `MONGO_URI` and a strong `JWT_SECRET`. The server also loads a project-root `.env` if you keep your settings there; project-root values take precedence over `server/.env`.
4. Configure `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS`, and `EMAIL_FROM` for OTP email. Port 465 uses TLS automatically; set `EMAIL_SECURE=true` to enable it explicitly. For Gmail, use a Google App Password, not your normal account password.
5. Configure `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in the server environment for chat images and profile pictures. Keep the Cloudinary secret on the server only.
6. Start MongoDB, then run:

```bash
npm run dev
```

7. Open http://localhost:5173.

SMTP must be configured for OTP sign-in in every environment. The API does not expose OTPs in responses or in the login screen. After verifying an email, existing users sign in; new users are prompted to create an account with their name.
Images are limited to JPEG, PNG, WebP, or GIF files up to 5 MB. Audio/video calls use WebRTC; group calls use peer-to-peer mesh and allow up to six participants, including the caller. Missed, declined, cancelled, and completed calls appear in the conversation and the call history. Restrictive networks may require a TURN service.

## Deploy

The client and API are deployed separately: Vercel hosts the Vite client, and Render hosts the Express/Socket.IO API. MongoDB Atlas, SMTP, and Cloudinary credentials must be configured in the hosting dashboards; do not commit secrets.

1. In Render, create a new Blueprint from this GitHub repository and deploy `render.yaml`. Set `MONGO_URI`, `EMAIL_USER`, `EMAIL_PASS`, and `EMAIL_FROM` when prompted. Add the Cloudinary credentials to enable image uploads.
2. Copy the Render service's public URL. Set its `CLIENT_URL` environment variable to the Vercel client URL once that URL is assigned, then redeploy the Render service.
3. In Vercel, import the same repository and set the project root directory to `client`. Use `npm run build` as the build command and `dist` as the output directory.
4. In Vercel project environment variables, set `VITE_API_URL` to the Render service URL followed by `/api` (for example, `https://nexora-api.onrender.com/api`), then deploy or redeploy the client.

## Main folders
- `client/` — React + Vite interface
- `server/src/models/` — Mongoose models
- `server/src/routes/` — authentication, profiles, chats, messages and call history
- `server/src/server.js` — Express and Socket.IO server

## API overview
- `POST /api/auth/send-otp` — request a 6-digit email code
- `POST /api/auth/verify-otp` — verify code; existing users receive a JWT, new users receive a short-lived account-creation token
- `POST /api/auth/create-account` — create a new account after email verification
- `GET /api/auth/me` — current user
- `POST /api/auth/avatar` — upload the current user's profile picture
- `PATCH /api/auth/profile` — update name/about/avatar URL
- `GET /api/chats/users` — list users
- `GET /api/chats` — current user's conversations
- `POST /api/chats/direct/:userId` — create/open a direct chat
- `POST /api/chats/group` — create a group (two or more other members)
- `GET /api/chats/:chatId/messages` — load messages
- `POST /api/chats/:chatId/messages` — send a text message
- `POST /api/chats/:chatId/images` — upload and send an image
- `POST /api/chats/:chatId/calls` — create a direct or group call record before signaling (group calls allow up to six participants)
- `GET /api/calls` — list the current user's completed and unanswered calls
- `POST /api/chats/:chatId/read` — mark incoming messages read
- `GET /api/health` — health check

## Important next integrations before production
- Voice/video: configure a TURN service for networks where public STUN is insufficient; use HTTPS in production and test calls across networks.
- Security: add request validation, stronger OTP attempt limits and IP throttling, account abuse controls, Helmet, structured logging, audit trails, secure deployment secrets, and automated tests. Use HTTPS in production.
- Group administration, message deletion/editing, push notifications, end-to-end encryption, and pagination are not implemented in this starter.

This is a runnable development foundation, not a production-audited or end-to-end encrypted messenger.
