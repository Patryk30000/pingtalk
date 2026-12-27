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
