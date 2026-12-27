const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Client, Events, GatewayIntentBits, WebhookClient } = require("discord.js");

const maximumUploadSize = 19 * 1024 * 1024;

function readLocalSettings() {
    const envPath = path.join(__dirname, ".env");
    if (!fs.existsSync(envPath)) return;

    fs.readFileSync(envPath, "utf8").split(/\r?\n/).forEach(function(line) {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) return;
        let value = match[2];
        if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        process.env[match[1]] = value;
    });
}

async function hashFile(filePath) {
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
    return hash.digest("hex");
}

async function sendProject(sendMessage) {
    const configuredArchive = process.env.PINGTALK_ARCHIVE || "pingtalk-full-project.zip";
    const archivePath = path.resolve(__dirname, configuredArchive);
    if (!fs.existsSync(archivePath)) throw new Error("Project archive not found: " + archivePath);
    if (path.extname(archivePath).toLowerCase() !== ".zip") throw new Error("The project archive must be a .zip file.");

    const fileInfo = fs.statSync(archivePath);
    if (!fileInfo.isFile() || fileInfo.size === 0) throw new Error("The project archive is empty or invalid.");
    if (fileInfo.size > maximumUploadSize) {
        throw new Error("The ZIP is " + (fileInfo.size / 1024 / 1024).toFixed(2) + " MiB. Keep it below 19 MiB for a normal Discord server.");
    }
    const checksum = await hashFile(archivePath);

    await sendMessage({
        content: "Pingtalk full project ZIP (" + (fileInfo.size / 1024 / 1024).toFixed(2) + " MiB). SHA-256: " + checksum,
        files: [{ attachment: archivePath, name: path.basename(archivePath) }],
        allowedMentions: { parse: [] }
    });

    console.log("Sent the Pingtalk project ZIP.");
}

async function waitForReady(client, token) {
    client.on(Events.Error, function(error) {
        console.error("Discord client error:", error.message);
    });
    await new Promise(function(resolve, reject) {
        const timer = setTimeout(function() {
            reject(new Error("The Discord bot did not become ready in time."));
        }, 30000);
        client.once(Events.ClientReady, function() {
            clearTimeout(timer);
            resolve();
        });
        client.login(token).catch(function(error) {
            clearTimeout(timer);
            reject(error);
        });
    });
}

async function main() {
    readLocalSettings();
    const webhookUrl = (process.env.DISCORD_WEBHOOK_URL || "").trim();
    const botToken = (process.env.DISCORD_BOT_TOKEN || "").trim();
    const channelId = (process.env.DISCORD_CHANNEL_ID || "").trim();

    if (webhookUrl) {
        const webhook = new WebhookClient({ url: webhookUrl });
        try {
            await sendProject(function(message) { return webhook.send(message); });
        } finally {
            webhook.destroy();
        }
        return;
    }

    if (!botToken || !channelId) {
        throw new Error("Set DISCORD_WEBHOOK_URL, or set both DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID in .env.");
    }

    const client = new Client({ intents: [GatewayIntentBits.Guilds] });
    try {
        await waitForReady(client, botToken);
        const channel = await client.channels.fetch(channelId);
        if (!channel || typeof channel.send !== "function") {
            throw new Error("The bot cannot send messages in that channel.");
        }
        await sendProject(function(message) { return channel.send(message); });
    } finally {
        await client.destroy();
    }
}

main().catch(function(error) {
    console.error("Discord upload failed:", error.message);
    process.exitCode = 1;
});
