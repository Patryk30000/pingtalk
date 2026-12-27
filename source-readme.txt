Pingtalk all-in-one project

This bundle includes the website and Node messaging server, Android Studio project, macOS app bundle, Windows app packages, Android APK, logos, background, setup files, and project folders.

Run the website and messaging server locally:
1. Install Node.js.
2. Extract the project files to one folder.
3. Open a terminal in that folder and run: npm start
4. Open http://127.0.0.1:5500/

Open the Android project in Android Studio to build the Android app. The macOS bundle files are under Contents/.

Private chats support voice and video calls plus screen sharing in browsers that support display capture. Both clients must connect to the same live Pingtalk server over HTTPS or localhost. incoming.wav and outgoing.wav play during ringing. Android asks for microphone/camera access. Some networks need a TURN relay, which is not included.

Private chats, group chats, and Saved Messages support image and file sharing
up to 10 MB per file. Uploads are stored in data/uploads. On Render, set
PINGTALK_DATA_DIR to a persistent disk path to keep attachments through service
restarts and deploys.

Optional Discord archive sender: copy .env.example to .env and set either
DISCORD_WEBHOOK_URL, or both DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID. Keep
.env private. After installing the package dependencies, run
npm run discord:send. The bot posts the project archive as one ZIP attachment
when it is under 19 MiB. This sender runs only when started manually; npm start
does not send anything to Discord.

The data folder contains clean starter JSON files. Live account records, messages, contacts, groups, and blocks are not included in the public download.
