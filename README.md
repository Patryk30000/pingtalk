# Pingtalk for Android

`Pingtalk.apk` is an installable Android app. It is a full-screen native
Android WebView shell around Pingtalk with no address bar and no navigation to
outside sites.

## Connecting

- The Windows app starts the included Node server locally at
  `http://127.0.0.1:5500/`.
- The Android APK currently opens `https://pingtalk-tktn.onrender.com/`.
  Point each client at the same server URL to share chats.
- The installed app has no address bar or server selector by design. To point
  a development build at a LAN server, change `DEFAULT_URL` near the top of
  `MainActivity.java` and rebuild the APK.

The Android project is under `app/` and can be opened in Android Studio. The
Node server in this folder serves the website and messaging API. `Pingtalk.exe`
starts it automatically; `npm start` is available for local development.

Private chats support voice and video calls, plus screen sharing in browsers
that provide display capture. Calls use WebRTC media and the Pingtalk server
for signaling, so both people need to be on the same live server. Use HTTPS
for a hosted server or localhost for local development. The Android app asks
for microphone and camera access when you start or answer a call. Some
restrictive networks need a TURN relay, which this project does not include.
Incoming and outgoing call sounds are stored as WAV files and play while a
call is ringing.

## Sharing files

Private chats, group chats, and Saved Messages can share images and files up
to 10 MB each. The server stores uploads in `data/uploads/`. On Render, set
`PINGTALK_DATA_DIR` to a persistent disk path so uploaded files survive a
restart or deployment.

## Discord archive sender

The optional `discord-send.js` script posts `pingtalk-full-project.zip` as one
ZIP attachment to a Discord webhook or bot channel. Copy `.env.example` to `.env`
and set `DISCORD_WEBHOOK_URL`, or set both `DISCORD_BOT_TOKEN` and
`DISCORD_CHANNEL_ID`. Keep `.env` private. Install the package dependencies,
then run `npm run discord:send` when you want to send the archive. The sender
checks that the ZIP is under 19 MiB before posting. It does not run with the
Pingtalk server.
