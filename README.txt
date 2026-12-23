Pingtalk for Windows

Double-click Pingtalk.exe to start the included server and open the local
messaging app in a dedicated Microsoft Edge window at http://127.0.0.1:5500/.
Keep Pingtalk.exe beside server.js and the website files. The server creates
data/ automatically and stores messages on this computer.

`npm start` runs the server without opening Edge. `npm run open` starts the
server and opens the app. Do not start either while Pingtalk.exe is running.

For another device to use this server, expose port 5500 with localhost.run and
open the tunnel URL on that device. The public someone5577.net/pingtalk page
currently serves static files without the messaging API, so it cannot send or
receive messages until that web server proxies the API to this Node server.
