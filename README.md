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
