Pingtalk for Windows

Double-click Pingtalk.exe to start the included server and open the local
messaging app in a dedicated Microsoft Edge window at http://127.0.0.1:5500/.
The EXE contains the server and website files, so you can copy and run just
the EXE from any folder. It creates its chat data under your Windows AppData
folder. Use `Pingtalk-local.exe --server-only` to run the server without Edge.

`npm start` runs the server without opening Edge. `npm run open` starts the
server and opens the app. Do not start either while Pingtalk.exe is running.

For another device to use this server, expose port 5500 with localhost.run and
open the tunnel URL on that device. The public someone5577.net/pingtalk page
currently serves static files without the messaging API, so it cannot send or
receive messages until that web server proxies the API to this Node server.

Private chats have voice/video calls and screen sharing in browsers that
support display capture. Use HTTPS on a hosted server or localhost locally,
and allow microphone/camera access. Calls use WebRTC and a public STUN server;
networks that block direct connections may need a TURN relay, which is not
included. The incoming.wav and outgoing.wav files play during ringing.

Chats also support sharing images and other files up to 10 MB. Attachments are
stored in the data/uploads folder beside the chat data. On Render, set
PINGTALK_DATA_DIR to a persistent disk path so uploads remain available after
restarts and deployments.

Optional Discord archive sender: copy .env.example to .env and enter either a
Discord webhook URL, or a bot token plus channel ID. Keep .env private. Install
the package dependencies once, then run npm run discord:send to post the full
project ZIP as one ZIP attachment. It stops with a clear size message if the
ZIP grows above 19 MiB. The regular Pingtalk server does not send anything to
Discord.
