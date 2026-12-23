const fs = require("fs");
const path = require("path");
const http = require("http");
const childProcess = require("child_process");

const appFolder = __dirname;
const appUrl = "http://127.0.0.1:5500/";

function waitForServer() {
    return new Promise(function(resolve, reject) {
        let attempts = 0;
        function check() {
            const request = http.get(appUrl + "api/health", function(response) {
                response.resume();
                if (response.statusCode === 200) return resolve();
                retry();
            });
            request.setTimeout(1000, function() { request.destroy(); });
            request.on("error", retry);
        }
        function retry() {
            attempts += 1;
            if (attempts >= 40) return reject(new Error("Pingtalk did not start on port 5500. Close any other app using that port and try again."));
            setTimeout(check, 250);
        }
        check();
    });
}

function edgePath() {
    const candidates = [
        path.join(process.env.ProgramFiles || "", "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(process.env["ProgramFiles(x86)"] || "", "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Edge", "Application", "msedge.exe")
    ];
    return candidates.find(function(candidate) { return fs.existsSync(candidate); });
}

async function main() {
    const edge = edgePath();
    if (!edge) throw new Error("Microsoft Edge was not found.");
    const localServer = require(path.join(appFolder, "server.js")).startServer();
    await waitForServer();
    const profile = path.join(process.env.LOCALAPPDATA || appFolder, "Pingtalk", "BrowserProfile");
    fs.mkdirSync(profile, { recursive: true });
    const browser = childProcess.spawn(edge, [
        "--app=" + appUrl,
        "--new-window",
        "--no-first-run",
        "--no-default-browser-check",
        "--user-data-dir=" + profile
    ], { detached: true, stdio: "ignore", windowsHide: true });
    browser.once("exit", function() {
        if (localServer && localServer.listening) localServer.close();
    });
    browser.once("error", function() {
        if (localServer && localServer.listening) localServer.close();
    });
}

main().catch(function(error) {
    console.error(error.message);
    process.exitCode = 1;
});
