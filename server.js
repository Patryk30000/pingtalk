const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
let sea = null;
try { sea = require("node:sea"); } catch (error) {}

// Render supplies PORT at runtime. Keep the named variables for local setups.
const port = Number(process.env.PORT || process.env.PINGTALK_PORT || process.env.PINGDROP_PORT) || 5500;
const host = process.env.HOST || (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const siteFolder = __dirname;
const dataFolder = process.env.PINGTALK_DATA_DIR || process.env.PINGDROP_DATA_DIR || path.join(siteFolder, "data");
const uploadsFolder = path.join(dataFolder, "uploads");
const usersFile = path.join(dataFolder, "users.json");
const messagesFile = path.join(dataFolder, "messages.json");
const blocksFile = path.join(dataFolder, "blocks.json");
const contactsFile = path.join(dataFolder, "contacts.json");
const groupsFile = path.join(dataFolder, "groups.json");
const sessionsFile = path.join(dataFolder, "sessions.json");
const sessions = new Map();
const authAttempts = new Map();
const messageStreams = new Set();
const callStreams = new Set();
const activeCalls = new Map();
const scrypt = promisify(crypto.scrypt);
const sessionLength = 12 * 60 * 60 * 1000;
const idleSessionLength = 60 * 60 * 1000;
const rateLimitWindow = 10 * 60 * 1000;
const rateLimitMaximum = 8;
const scryptOptions = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const legacyScryptOptions = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function prepareUserFile() {
    fs.mkdirSync(dataFolder, { recursive: true });
    fs.mkdirSync(uploadsFolder, { recursive: true });
    if (!fs.existsSync(usersFile)) fs.writeFileSync(usersFile, "[]");
    if (!fs.existsSync(messagesFile)) fs.writeFileSync(messagesFile, "{}");
    if (!fs.existsSync(blocksFile)) fs.writeFileSync(blocksFile, "{}");
    if (!fs.existsSync(contactsFile)) fs.writeFileSync(contactsFile, "{}");
    if (!fs.existsSync(groupsFile)) fs.writeFileSync(groupsFile, "{}");
    if (!fs.existsSync(sessionsFile)) fs.writeFileSync(sessionsFile, "[]");
}

function readUsers() {
    prepareUserFile();
    const users = JSON.parse(fs.readFileSync(usersFile, "utf8"));
    if (!Array.isArray(users)) throw new Error("The user file is not an array.");
    return users;
}

function writeUsers(users) {
    fs.writeFileSync(usersFile, JSON.stringify(users, null, 2), { encoding: "utf8", mode: 0o600 });
}

function readMessages() {
    prepareUserFile();
    const messages = JSON.parse(fs.readFileSync(messagesFile, "utf8"));
    if (!messages || Array.isArray(messages) || typeof messages !== "object") {
        throw new Error("The message file is not an object.");
    }
    let changed = false;
    Object.keys(messages).forEach(function(key) {
        if (!Array.isArray(messages[key])) return;
        messages[key].forEach(function(message) {
            if (!message.id) {
                message.id = crypto.randomBytes(16).toString("hex");
                changed = true;
            }
        });
    });
    if (changed) writeMessages(messages);
    return messages;
}

function writeMessages(messages) {
    fs.writeFileSync(messagesFile, JSON.stringify(messages, null, 2), { encoding: "utf8", mode: 0o600 });
}

function deleteAttachmentFile(attachmentId) {
    if (!/^[a-f0-9]{32}$/i.test(attachmentId || "")) return;
    try { fs.unlinkSync(path.join(uploadsFolder, attachmentId)); }
    catch (error) {
        if (error.code !== "ENOENT") console.warn("Could not remove an attachment:", error.message);
    }
}

function deleteConversationAttachments(conversation) {
    if (!Array.isArray(conversation)) return;
    conversation.forEach(function(message) {
        if (message.attachment) deleteAttachmentFile(message.attachment.id);
    });
}

function imageTypeFor(buffer) {
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
    if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return "image/jpeg";
    if (buffer.length >= 6 && (buffer.toString("ascii", 0, 6) === "GIF87a" || buffer.toString("ascii", 0, 6) === "GIF89a")) return "image/gif";
    if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
    return "application/octet-stream";
}

function readBlocks() {
    prepareUserFile();
    const blocks = JSON.parse(fs.readFileSync(blocksFile, "utf8"));
    if (!blocks || Array.isArray(blocks) || typeof blocks !== "object") {
        throw new Error("The block list file is not an object.");
    }
    return blocks;
}

function writeBlocks(blocks) {
    fs.writeFileSync(blocksFile, JSON.stringify(blocks, null, 2), { encoding: "utf8", mode: 0o600 });
}

function hasBlocked(blocks, username, contactUsername) {
    const blockedUsers = blocks[username.toLowerCase()];
    return Array.isArray(blockedUsers) && blockedUsers.includes(contactUsername.toLowerCase());
}

function readContactLists() {
    prepareUserFile();
    const contactLists = JSON.parse(fs.readFileSync(contactsFile, "utf8"));
    if (!contactLists || Array.isArray(contactLists) || typeof contactLists !== "object") {
        throw new Error("The contact list file is not an object.");
    }
    return contactLists;
}

function writeContactLists(contactLists) {
    fs.writeFileSync(contactsFile, JSON.stringify(contactLists, null, 2), { encoding: "utf8", mode: 0o600 });
}

function readGroups() {
    prepareUserFile();
    const groups = JSON.parse(fs.readFileSync(groupsFile, "utf8"));
    if (!groups || Array.isArray(groups) || typeof groups !== "object") {
        throw new Error("The group file is not an object.");
    }
    return groups;
}

function writeGroups(groups) {
    fs.writeFileSync(groupsFile, JSON.stringify(groups, null, 2), { encoding: "utf8", mode: 0o600 });
}

function loadSessions() {
    sessions.clear();
    try {
        const saved = JSON.parse(fs.readFileSync(sessionsFile, "utf8"));
        const now = Date.now();
        if (!Array.isArray(saved)) return;
        saved.forEach(function(entry) {
            if (!Array.isArray(entry) || entry.length !== 2) return;
            const key = entry[0];
            const session = entry[1];
            if (typeof key !== "string" || !session || typeof session.username !== "string") return;
            if (Number(session.expires) <= now || Number(session.lastSeen) + idleSessionLength <= now) return;
            sessions.set(key, { username: session.username, lastSeen: Number(session.lastSeen), expires: Number(session.expires) });
        });
    } catch (error) {
        sessions.clear();
    }
}

function saveSessions() {
    fs.writeFileSync(sessionsFile, JSON.stringify(Array.from(sessions.entries()), null, 2), { encoding: "utf8", mode: 0o600 });
}

async function makeHash(pin, salt, options) {
    const hash = await scrypt(pin, salt, 64, options || scryptOptions);
    return hash.toString("hex");
}

async function checkPin(pin, user) {
    const storedHash = Buffer.from(user.pinHash, "hex");
    const options = user.hashVersion === 2 ? scryptOptions : legacyScryptOptions;
    const enteredHash = Buffer.from(await makeHash(pin, user.salt, options), "hex");
    return storedHash.length === enteredHash.length && crypto.timingSafeEqual(storedHash, enteredHash);
}

function readCookies(request) {
    const cookies = {};
    const header = request.headers.cookie || "";
    header.split(";").forEach(function(part) {
        const pieces = part.trim().split("=");
        if (pieces.length > 1) cookies[pieces[0]] = pieces.slice(1).join("=");
    });
    return cookies;
}

function isSecureRequest(request) {
    return (request.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

function sessionCookieName(request) {
    return isSecureRequest(request) ? "__Host-pingtalk_session" : "pingtalk_session";
}

function sessionToken(request) {
    const cookies = readCookies(request);
    return cookies[sessionCookieName(request)] || cookies["pingtalk_session"] || cookies["__Host-pingtalk_session"] || cookies["pingdrop_session"] || cookies["__Host-pingdrop_session"];
}

function tokenDigest(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function currentUser(request) {
    const token = sessionToken(request);
    if (!token) return null;

    const key = tokenDigest(token);
    const session = sessions.get(key);
    if (!session) return null;

    const now = Date.now();
    if (session.expires < now || session.lastSeen + idleSessionLength < now) {
        sessions.delete(key);
        saveSessions();
        return null;
    }

    session.lastSeen = now;
    saveSessions();
    return session.username;
}

function startSession(username) {
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(tokenDigest(token), {
        username: username,
        lastSeen: Date.now(),
        expires: Date.now() + sessionLength
    });
    saveSessions();
    return token;
}

function sessionCookie(request, value, maxAge) {
    const secure = isSecureRequest(request) ? "; Secure" : "";
    return sessionCookieName(request) + "=" + value + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" + maxAge + secure;
}

function securityHeaders(request) {
    const headers = {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "camera=(self), microphone=(self), geolocation=()",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    };

    if (isSecureRequest(request)) {
        headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
        headers["Content-Security-Policy"] += "; upgrade-insecure-requests";
    }
    return headers;
}

function sendJson(request, response, status, data, cookie) {
    const headers = Object.assign(securityHeaders(request), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
    });
    if (cookie) headers["Set-Cookie"] = cookie;
    response.writeHead(status, headers);
    response.end(JSON.stringify(data));
}

function readBody(request) {
    return new Promise(function(resolve, reject) {
        let body = "";
        let finished = false;

        request.on("data", function(chunk) {
            if (finished) return;
            body += chunk;
            if (body.length > 32000) {
                finished = true;
                reject(new Error("Request body too large."));
                request.resume();
            }
        });

        request.on("end", function() {
            if (finished) return;
            try {
                finished = true;
                resolve(JSON.parse(body || "{}"));
            } catch (error) {
                finished = true;
                reject(error);
            }
        });

        request.on("error", function(error) {
            if (!finished) {
                finished = true;
                reject(error);
            }
        });
    });
}

function readUploadBody(request, maximumSize) {
    return new Promise(function(resolve, reject) {
        const chunks = [];
        let totalSize = 0;
        let tooLarge = false;

        request.on("data", function(chunk) {
            if (tooLarge) return;
            totalSize += chunk.length;
            if (totalSize > maximumSize) {
                tooLarge = true;
                chunks.length = 0;
                const error = new Error("Files must be 10 MB or smaller.");
                error.status = 413;
                reject(error);
                request.resume();
                return;
            }
            chunks.push(chunk);
        });

        request.on("end", function() {
            if (!tooLarge) resolve(Buffer.concat(chunks, totalSize));
        });

        request.on("error", function(error) {
            if (!tooLarge) reject(error);
        });
    });
}

function clientKey(request) {
    const forwarded = request.headers["x-forwarded-for"];
    return (forwarded ? forwarded.split(",")[0] : request.socket.remoteAddress || "unknown").trim();
}

function tooManyAuthAttempts(request) {
    const key = clientKey(request);
    const now = Date.now();
    const recent = (authAttempts.get(key) || []).filter(function(time) {
        return time > now - rateLimitWindow;
    });
    authAttempts.set(key, recent);
    return recent.length >= rateLimitMaximum;
}

function recordAuthAttempt(request) {
    const key = clientKey(request);
    const attempts = authAttempts.get(key) || [];
    attempts.push(Date.now());
    authAttempts.set(key, attempts);
}

function clearAuthAttempts(request) {
    authAttempts.delete(clientKey(request));
}

function isSameOrigin(request) {
    const origin = request.headers.origin;
    if (!origin) return true;

    try {
        const forwardedHost = (request.headers["x-forwarded-host"] || request.headers.host || "").split(",")[0].trim();
        if (!forwardedHost) return false;
        const expectedProtocol = isSecureRequest(request) ? "https" : "http";
        const expected = new URL(expectedProtocol + "://" + forwardedHost);
        const received = new URL(origin);
        return received.hostname === expected.hostname && received.port === expected.port;
    } catch (error) {
        return false;
    }
}

function groupContactFor(username, groupId, group, usersByKey) {
    const usernameKey = username.toLowerCase();
    const members = group.members.map(function(memberKey) {
        return {
            username: usersByKey.get(memberKey) || memberKey,
            isOwner: group.owner === memberKey
        };
    });
    return {
        id: "group:" + groupId,
        name: group.name,
        kind: "group",
        canManage: group.owner === usernameKey,
        members: members,
        memberCount: members.length
    };
}

function contactListFor(username) {
    const contacts = [
        { id: "bot", name: "Pingtalk Bot", kind: "bot" },
        { id: "saved", name: "Saved Messages", kind: "saved" }
    ];
    const usernameKey = username.toLowerCase();
    const blocks = readBlocks();
    const contactLists = readContactLists();
    const savedKeys = Array.isArray(contactLists[usernameKey]) ? contactLists[usernameKey] : [];

    const users = readUsers();
    const usersByKey = new Map(users.map(function(user) { return [user.usernameKey, user.username]; }));
    users.forEach(function(user) {
        if (user.usernameKey !== usernameKey && savedKeys.includes(user.usernameKey)) {
            contacts.push({ id: "user:" + user.usernameKey, name: user.username, kind: "user", blocked: hasBlocked(blocks, usernameKey, user.usernameKey) });
        }
    });

    const groups = readGroups();
    Object.keys(groups).forEach(function(groupId) {
        const group = groups[groupId];
        if (!group || !Array.isArray(group.members) || !group.members.includes(usernameKey)) return;
        contacts.push(groupContactFor(username, groupId, group, usersByKey));
    });

    return contacts;
}

function findContact(username, contactId) {
    contactId = typeof contactId === "string" ? contactId.trim() : "";
    if (contactId === "bot") return { id: "bot", name: "Pingtalk Bot", kind: "bot" };
    if (contactId === "saved") return { id: "saved", name: "Saved Messages", kind: "saved" };
    if (/^group:[a-f0-9]{32}$/i.test(contactId)) {
        const groupId = contactId.slice(6).toLowerCase();
        const group = readGroups()[groupId];
        const usernameKey = username.toLowerCase();
        if (!group || !Array.isArray(group.members) || !group.members.includes(usernameKey)) return null;
        const usersByKey = new Map(readUsers().map(function(user) { return [user.usernameKey, user.username]; }));
        return groupContactFor(username, groupId, group, usersByKey);
    }
    if (/^note:[a-zA-Z0-9 ._-]{1,80}$/.test(contactId)) {
        return { id: contactId, name: contactId.slice(5), kind: "note" };
    }
    if (!/^user:[a-z0-9_]{3,32}$/i.test(contactId) && !/^[a-z0-9_]{3,32}$/i.test(contactId)) return null;

    const contactKey = contactId.toLowerCase().startsWith("user:") ? contactId.slice(5).toLowerCase() : contactId.toLowerCase();
    const user = readUsers().find(function(item) {
        return item.usernameKey === contactKey && item.usernameKey !== username.toLowerCase();
    });
    if (!user) return null;
    const contactLists = readContactLists();
    const savedKeys = contactLists[username.toLowerCase()];
    if (!Array.isArray(savedKeys) || !savedKeys.includes(user.usernameKey)) return null;
    return { id: contactId, name: user.username, kind: "user", usernameKey: user.usernameKey };
}

function conversationKey(username, contact) {
    const usernameKey = username.toLowerCase();
    if (contact.kind === "group") return contact.id;
    if (contact.kind === "user") {
        return "dm:" + [usernameKey, contact.usernameKey].sort().join(":");
    }
    return "solo:" + usernameKey + ":" + contact.id;
}

function messagesForClient(messages, username) {
    const usernameKey = username.toLowerCase();
    return messages.map(function(message) {
        let from = "them";
        if (message.from === usernameKey) from = "me";
        if (message.from === "bot") from = "bot";
        return {
            id: message.id,
            from: from,
            fromName: message.fromName || "",
            text: message.text,
            createdAt: message.createdAt,
            editedAt: message.editedAt || null,
            attachment: message.attachment ? {
                id: message.attachment.id,
                name: message.attachment.name,
                mimeType: message.attachment.mimeType,
                size: message.attachment.size
            } : null
        };
    });
}

function botReply(text) {
    const lowerText = text.toLowerCase();
    if (lowerText.includes("hello") || lowerText.includes("hi")) {
        return "Hey! I am Pingtalk Bot. You can message me whenever you want.";
    }
    if (lowerText.includes("help")) {
        return "Try Saved Messages for notes, or send me a message to test the chat.";
    }
    if (lowerText.includes("time")) {
        return "I do not have a clock, but your message arrived successfully.";
    }
    return "I received your message: \"" + text + "\"";
}

function contactForConversation(username, key) {
    const usernameKey = username.toLowerCase();
    if (key.startsWith("group:")) {
        const groupId = key.slice(6);
        const group = readGroups()[groupId];
        if (!group || !Array.isArray(group.members) || !group.members.includes(usernameKey)) return null;
        const usersByKey = new Map(readUsers().map(function(user) { return [user.usernameKey, user.username]; }));
        return groupContactFor(username, groupId, group, usersByKey);
    }
    const dmPrefix = "dm:";
    if (key.startsWith(dmPrefix)) {
        const people = key.slice(dmPrefix.length).split(":");
        if (!people.includes(usernameKey)) return null;
        const otherKey = people.find(function(person) { return person !== usernameKey; });
        const user = readUsers().find(function(item) { return item.usernameKey === otherKey; });
        return { id: "user:" + otherKey, name: user ? user.username : otherKey, kind: "user" };
    }

    const soloPrefix = "solo:" + usernameKey + ":";
    if (key.startsWith(soloPrefix)) {
        const contactId = key.slice(soloPrefix.length);
        if (contactId === "bot") return { id: "bot", name: "Pingtalk Bot", kind: "bot" };
        if (contactId === "saved") return { id: "saved", name: "Saved Messages", kind: "saved" };
        if (contactId.startsWith("note:")) return { id: contactId, name: contactId.slice(5), kind: "note" };
    }
    return null;
}

function sendStreamUpdate(stream, conversation, contact) {
    try {
        const data = { messages: messagesForClient(conversation, stream.username), contact: contact || null };
        stream.response.write("data: " + JSON.stringify(data) + "\n\n");
    } catch (error) {
        messageStreams.delete(stream);
    }
}

function notifyMessageStreams(key, conversation) {
    messageStreams.forEach(function(stream) {
        if (stream.global) {
            try {
                const contact = contactForConversation(stream.username, key);
                if (contact) sendStreamUpdate(stream, conversation, contact);
            } catch (error) {}
        } else if (stream.key === key) {
            sendStreamUpdate(stream, conversation, stream.contact);
        }
    });
}

function notifyGroupRemoval(groupId, affectedMembers, action) {
    const contactId = "group:" + groupId;
    const data = "data: " + JSON.stringify({ deletedGroupId: groupId, action: action }) + "\n\n";
    messageStreams.forEach(function(stream) {
        if (!affectedMembers.includes(stream.username.toLowerCase())) return;
        if (!stream.global && stream.key !== contactId) return;
        try { stream.response.write(data); }
        catch (error) { messageStreams.delete(stream); }
    });
}

function notifyGroupUpdated(groupId, members) {
    const data = "data: " + JSON.stringify({ updatedGroupId: groupId }) + "\n\n";
    messageStreams.forEach(function(stream) {
        if (!stream.global || !members.includes(stream.username.toLowerCase())) return;
        try { stream.response.write(data); }
        catch (error) { messageStreams.delete(stream); }
    });
}

function sendCallEvent(stream, event) {
    try { stream.response.write("data: " + JSON.stringify(event) + "\n\n"); }
    catch (error) { callStreams.delete(stream); }
}

function notifyCallUser(usernameKey, event) {
    callStreams.forEach(function(stream) {
        if (stream.usernameKey === usernameKey) sendCallEvent(stream, event);
    });
}

function endCallsBetween(firstUser, secondUser) {
    activeCalls.forEach(function(call, callId) {
        const samePair = (call.callerKey === firstUser && call.targetKey === secondUser) ||
            (call.callerKey === secondUser && call.targetKey === firstUser);
        if (!samePair) return;
        activeCalls.delete(callId);
        notifyCallUser(firstUser, { type: "ended", callId: callId, reason: "blocked" });
        notifyCallUser(secondUser, { type: "ended", callId: callId, reason: "blocked" });
    });
}

function pruneCalls() {
    const now = Date.now();
    activeCalls.forEach(function(call, callId) {
        const maximumAge = call.status === "ringing" ? 90 * 1000 : 2 * 60 * 60 * 1000;
        if (now - call.createdAt > maximumAge) {
            activeCalls.delete(callId);
            notifyCallUser(call.callerKey, { type: "ended", callId: callId, reason: "timeout" });
            notifyCallUser(call.targetKey, { type: "ended", callId: callId, reason: "timeout" });
        }
    });
}

function validCallOffer(offer) {
    return offer && typeof offer === "object" && offer.type === "offer" &&
        typeof offer.sdp === "string" && offer.sdp.length > 0 && offer.sdp.length <= 24000;
}

function validCallAnswer(answer) {
    return answer && typeof answer === "object" && answer.type === "answer" &&
        typeof answer.sdp === "string" && answer.sdp.length > 0 && answer.sdp.length <= 24000;
}

function validIceCandidate(candidate) {
    return candidate && typeof candidate === "object" &&
        typeof candidate.candidate === "string" && candidate.candidate.length <= 4000 &&
        (candidate.sdpMid === null || typeof candidate.sdpMid === "string") &&
        (candidate.sdpMLineIndex === null || Number.isInteger(candidate.sdpMLineIndex)) &&
        (candidate.usernameFragment === undefined || candidate.usernameFragment === null ||
            (typeof candidate.usernameFragment === "string" && candidate.usernameFragment.length <= 256));
}

function publicUser(username) {
    return { username: username };
}

function attachmentForUser(username, attachmentId) {
    const allMessages = readMessages();
    const keys = Object.keys(allMessages);
    for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        const contact = contactForConversation(username, key);
        if (!contact || !findContact(username, contact.id)) continue;
        const conversation = allMessages[key];
        if (!Array.isArray(conversation)) continue;
        const message = conversation.find(function(item) {
            return item.attachment && item.attachment.id === attachmentId;
        });
        if (message) return message.attachment;
    }
    return null;
}

async function handleApi(request, response, route) {
    if (route === "/api/health" && request.method === "GET") {
        return sendJson(request, response, 200, { ok: true, service: "Pingtalk", apiVersion: 1 });
    }

    if (route === "/api/me" && request.method === "GET") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        return sendJson(request, response, 200, publicUser(username));
    }

    if (route === "/api/bootstrap" && request.method === "GET") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        try {
            return sendJson(request, response, 200, { user: publicUser(username), contacts: contactListFor(username) });
        } catch (error) {
            return sendJson(request, response, 500, { error: "Pingtalk could not load your account." });
        }
    }

    if (route === "/api/contacts" && request.method === "GET") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        try { return sendJson(request, response, 200, { contacts: contactListFor(username) }); }
        catch (error) { return sendJson(request, response, 500, { error: "Contacts are unavailable." }); }
    }

    if (route === "/api/contacts" && request.method === "POST") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON form data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send a username." }); }

        const requestedName = typeof data.username === "string" ? data.username.trim() : "";
        if (!/^[a-zA-Z0-9_]{3,32}$/.test(requestedName)) {
            return sendJson(request, response, 400, { error: "Usernames must be 3-32 letters, numbers, or underscores." });
        }

        try {
            const usernameKey = username.toLowerCase();
            const target = readUsers().find(function(user) { return user.usernameKey === requestedName.toLowerCase(); });
            if (!target) return sendJson(request, response, 404, { error: "No account has that username." });
            if (target.usernameKey === usernameKey) return sendJson(request, response, 400, { error: "You cannot add yourself." });

            const contactLists = readContactLists();
            const savedKeys = Array.isArray(contactLists[usernameKey]) ? contactLists[usernameKey] : [];
            if (!savedKeys.includes(target.usernameKey)) savedKeys.push(target.usernameKey);
            contactLists[usernameKey] = savedKeys;
            writeContactLists(contactLists);

            return sendJson(request, response, 200, { contacts: contactListFor(username) });
        } catch (error) {
            return sendJson(request, response, 500, { error: "The contact could not be added." });
        }
    }

    if (route === "/api/groups" && request.method === "POST") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON form data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send a group name." }); }

        const name = typeof data.name === "string" ? data.name.trim() : "";
        if (!name || name.length > 60) return sendJson(request, response, 400, { error: "Group names must contain 1-60 characters." });

        try {
            const groupId = crypto.randomBytes(16).toString("hex");
            const usernameKey = username.toLowerCase();
            const groups = readGroups();
            groups[groupId] = {
                id: groupId,
                name: name,
                owner: usernameKey,
                members: [usernameKey],
                createdAt: new Date().toISOString()
            };
            writeGroups(groups);
            return sendJson(request, response, 201, { contacts: contactListFor(username), groupId: groupId });
        } catch (error) {
            return sendJson(request, response, 500, { error: "The group could not be created." });
        }
    }

    const groupMembersRoute = route.match(/^\/api\/groups\/([a-f0-9]{32})\/members$/i);
    if (groupMembersRoute && request.method === "POST") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON form data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send a username." }); }

        const requestedName = typeof data.username === "string" ? data.username.trim() : "";
        if (!/^[a-zA-Z0-9_]{3,32}$/.test(requestedName)) {
            return sendJson(request, response, 400, { error: "Usernames must be 3-32 letters, numbers, or underscores." });
        }

        try {
            const groups = readGroups();
            const groupId = groupMembersRoute[1].toLowerCase();
            const group = groups[groupId];
            const usernameKey = username.toLowerCase();
            if (!group || !Array.isArray(group.members) || !group.members.includes(usernameKey)) {
                return sendJson(request, response, 404, { error: "Group not found." });
            }
            if (group.owner !== usernameKey) {
                return sendJson(request, response, 403, { error: "Only the group creator can add people." });
            }
            const target = readUsers().find(function(user) { return user.usernameKey === requestedName.toLowerCase(); });
            if (!target) return sendJson(request, response, 404, { error: "No account has that username." });
            if (group.members.includes(target.usernameKey)) {
                return sendJson(request, response, 409, { error: "That account is already in this group." });
            }
            if (group.members.length >= 100) return sendJson(request, response, 409, { error: "This group already has 100 members." });

            group.members.push(target.usernameKey);
            groups[groupId] = group;
            writeGroups(groups);
            notifyGroupUpdated(groupId, group.members);
            return sendJson(request, response, 200, {
                contacts: contactListFor(username),
                addedUsername: target.username,
                groupName: group.name
            });
        } catch (error) {
            return sendJson(request, response, 500, { error: "The group member could not be added." });
        }
    }

    const groupRoute = route.match(/^\/api\/groups\/([a-f0-9]{32})$/i);
    if (groupRoute && request.method === "DELETE") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });

        try {
            const groupId = groupRoute[1].toLowerCase();
            const groups = readGroups();
            const group = groups[groupId];
            const usernameKey = username.toLowerCase();
            if (!group || !Array.isArray(group.members) || !group.members.includes(usernameKey)) {
                return sendJson(request, response, 404, { error: "Group not found." });
            }

            const isOwner = group.owner === usernameKey;
            const affectedMembers = isOwner ? group.members.slice() : [usernameKey];
            if (isOwner) {
                delete groups[groupId];
                const allMessages = readMessages();
                const conversation = allMessages["group:" + groupId] || [];
                delete allMessages["group:" + groupId];
                writeMessages(allMessages);
                deleteConversationAttachments(conversation);
            } else {
                group.members = group.members.filter(function(member) { return member !== usernameKey; });
                groups[groupId] = group;
            }
            writeGroups(groups);
            const action = isOwner ? "deleted" : "left";
            notifyGroupRemoval(groupId, affectedMembers, action);
            return sendJson(request, response, 200, {
                contacts: contactListFor(username),
                groupId: groupId,
                action: action
            });
        } catch (error) {
            return sendJson(request, response, 500, { error: "The group could not be removed." });
        }
    }

    if (route === "/api/blocks" && (request.method === "POST" || request.method === "DELETE")) {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON form data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send valid block data." }); }

        const contactId = typeof data.contactId === "string" ? data.contactId : "";
        try {
            const contact = findContact(username, contactId);
            if (!contact || contact.kind !== "user") {
                return sendJson(request, response, 404, { error: "Only an account contact can be blocked." });
            }

            const blocks = readBlocks();
            const usernameKey = username.toLowerCase();
            const blockedUsers = Array.isArray(blocks[usernameKey]) ? blocks[usernameKey] : [];
            const isBlocking = request.method === "POST";
            const alreadyBlocked = blockedUsers.includes(contact.usernameKey);
            if (isBlocking && !alreadyBlocked) blockedUsers.push(contact.usernameKey);
            if (!isBlocking && alreadyBlocked) blockedUsers.splice(blockedUsers.indexOf(contact.usernameKey), 1);
            blocks[usernameKey] = blockedUsers;
            writeBlocks(blocks);
            if (isBlocking) endCallsBetween(usernameKey, contact.usernameKey);

            return sendJson(request, response, 200, {
                blocked: isBlocking,
                contacts: contactListFor(username)
            });
        } catch (error) {
            return sendJson(request, response, 500, { error: "The block setting could not be saved." });
        }
    }

    if (route === "/api/messages" && request.method === "GET") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });

        const contactId = new URL(request.url, "http://localhost", "http://127.0.0.1").searchParams.get("contact") || "";
        try {
            const contact = findContact(username, contactId);
            if (!contact) return sendJson(request, response, 404, { error: "Contact not found." });
            const allMessages = readMessages();
            const conversation = allMessages[conversationKey(username, contact)] || [];
            return sendJson(request, response, 200, { messages: messagesForClient(conversation, username) });
        } catch (error) {
            return sendJson(request, response, 500, { error: "Messages are unavailable." });
        }
    }

    if (route === "/api/calls/stream" && request.method === "GET") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });

        const usernameKey = username.toLowerCase();
        pruneCalls();
        const headers = Object.assign(securityHeaders(request), {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
        });
        response.writeHead(200, headers);
        response.write("retry: 1000\n\n");
        const stream = { response: response, usernameKey: usernameKey };
        callStreams.add(stream);

        activeCalls.forEach(function(call, callId) {
            if (call.targetKey === usernameKey && call.status === "ringing") {
                sendCallEvent(stream, {
                    type: "incoming",
                    callId: callId,
                    from: call.callerName,
                    mode: call.mode,
                    offer: call.offer
                });
            }
        });

        const heartbeat = setInterval(function() {
            try { response.write(": ping\n\n"); }
            catch (error) { clearInterval(heartbeat); callStreams.delete(stream); }
        }, 20000);
        heartbeat.unref();
        request.on("close", function() {
            clearInterval(heartbeat);
            callStreams.delete(stream);
        });
        return;
    }

    if (route === "/api/calls/start" && request.method === "POST") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON call data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send valid call data." }); }

        const contactId = typeof data.contactId === "string" ? data.contactId : "";
        const mode = data.mode === "video" ? "video" : data.mode === "audio" ? "audio" : "";
        if (!mode || !validCallOffer(data.offer)) {
            return sendJson(request, response, 400, { error: "The call offer is invalid." });
        }

        try {
            const contact = findContact(username, contactId);
            if (!contact || contact.kind !== "user") {
                return sendJson(request, response, 404, { error: "Calls are available for private contacts only." });
            }

            const callerKey = username.toLowerCase();
            const targetKey = contact.usernameKey;
            const target = readUsers().find(function(user) { return user.usernameKey === targetKey; });
            const blocks = readBlocks();
            if (!target || hasBlocked(blocks, callerKey, targetKey) || hasBlocked(blocks, targetKey, callerKey)) {
                return sendJson(request, response, 403, { error: "This contact cannot receive calls right now." });
            }

            pruneCalls();
            let busy = false;
            activeCalls.forEach(function(call) {
                if (call.callerKey === callerKey || call.targetKey === callerKey ||
                    call.callerKey === targetKey || call.targetKey === targetKey) busy = true;
            });
            if (busy) return sendJson(request, response, 409, { error: "One of you is already in a call." });

            const callId = crypto.randomBytes(16).toString("hex");
            activeCalls.set(callId, {
                callerKey: callerKey,
                callerName: username,
                targetKey: targetKey,
                mode: mode,
                offer: data.offer,
                status: "ringing",
                createdAt: Date.now()
            });
            notifyCallUser(targetKey, {
                type: "incoming",
                callId: callId,
                from: username,
                mode: mode,
                offer: data.offer
            });
            return sendJson(request, response, 200, { callId: callId });
        } catch (error) {
            return sendJson(request, response, 500, { error: "The call could not be started." });
        }
    }

    if (route === "/api/calls/signal" && request.method === "POST") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON call data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send valid call data." }); }

        const callId = typeof data.callId === "string" ? data.callId : "";
        const type = typeof data.type === "string" ? data.type : "";
        if (!/^[a-f0-9]{32}$/i.test(callId)) return sendJson(request, response, 400, { error: "Call ID is invalid." });

        pruneCalls();
        const call = activeCalls.get(callId);
        const usernameKey = username.toLowerCase();
        if (!call || (call.callerKey !== usernameKey && call.targetKey !== usernameKey)) {
            return sendJson(request, response, 404, { error: "This call has ended." });
        }

        const isCaller = call.callerKey === usernameKey;
        const otherKey = isCaller ? call.targetKey : call.callerKey;
        const blocks = readBlocks();
        if (hasBlocked(blocks, usernameKey, otherKey) || hasBlocked(blocks, otherKey, usernameKey)) {
            activeCalls.delete(callId);
            notifyCallUser(otherKey, { type: "ended", callId: callId, reason: "blocked" });
            return sendJson(request, response, 403, { error: "This call is no longer allowed." });
        }

        if (type === "answer") {
            if (isCaller || call.status !== "ringing" || !validCallAnswer(data.answer)) {
                return sendJson(request, response, 400, { error: "The call answer is invalid." });
            }
            call.status = "active";
            notifyCallUser(call.targetKey, { type: "accepted", callId: callId });
            notifyCallUser(call.callerKey, { type: "answer", callId: callId, answer: data.answer });
            return sendJson(request, response, 200, { ok: true });
        }

        if (type === "ice") {
            if (!validIceCandidate(data.candidate)) {
                return sendJson(request, response, 400, { error: "The call network candidate is invalid." });
            }
            notifyCallUser(otherKey, { type: "ice", callId: callId, candidate: data.candidate });
            return sendJson(request, response, 200, { ok: true });
        }

        if (type === "screen") {
            if (call.status !== "active" || typeof data.sharing !== "boolean") {
                return sendJson(request, response, 400, { error: "The screen share signal is invalid." });
            }
            notifyCallUser(otherKey, { type: "screen", callId: callId, sharing: data.sharing });
            return sendJson(request, response, 200, { ok: true });
        }

        if (type === "decline" || type === "busy" || type === "hangup") {
            activeCalls.delete(callId);
            const reason = type === "decline" ? "declined" : type;
            notifyCallUser(otherKey, { type: "ended", callId: callId, reason: reason });
            notifyCallUser(usernameKey, { type: "ended", callId: callId, reason: reason });
            return sendJson(request, response, 200, { ok: true });
        }

        return sendJson(request, response, 400, { error: "Call signal type is invalid." });
    }

    const attachmentRoute = route.match(/^\/api\/attachments\/([a-f0-9]{32})$/i);
    if (attachmentRoute && request.method === "GET") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });

        try {
            const attachmentId = attachmentRoute[1].toLowerCase();
            const attachment = attachmentForUser(username, attachmentId);
            if (!attachment) return sendJson(request, response, 404, { error: "Attachment not found." });

            const filePath = path.join(uploadsFolder, attachmentId);
            const fileInfo = fs.statSync(filePath);
            if (!fileInfo.isFile()) return sendJson(request, response, 404, { error: "Attachment not found." });

            const isImage = ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(attachment.mimeType);
            const safeName = String(attachment.name || "download").replace(/[^\x20-\x7e]|["\\;]/g, "_") || "download";
            const encodedName = encodeURIComponent(attachment.name || "download").replace(/['()*]/g, function(character) {
                return "%" + character.charCodeAt(0).toString(16).toUpperCase();
            });
            const headers = Object.assign(securityHeaders(request), {
                "Content-Type": isImage ? attachment.mimeType : "application/octet-stream",
                "Content-Disposition": (isImage ? "inline" : "attachment") + "; filename=\"" + safeName + "\"; filename*=UTF-8''" + encodedName,
                "Content-Length": fileInfo.size,
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, no-store"
            });
            response.writeHead(200, headers);
            const fileStream = fs.createReadStream(filePath);
            fileStream.on("error", function(error) { response.destroy(error); });
            fileStream.pipe(response);
            return;
        } catch (error) {
            return sendJson(request, response, 404, { error: "Attachment not found." });
        }
    }

    if (route === "/api/messages/attachment" && request.method === "POST") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if ((request.headers["content-type"] || "").toLowerCase().split(";")[0] !== "application/octet-stream") {
            request.resume();
            return sendJson(request, response, 415, { error: "Send the file as binary data." });
        }

        let contactId;
        let fileName;
        try {
            contactId = decodeURIComponent(request.headers["x-pingtalk-contact"] || "");
            fileName = decodeURIComponent(request.headers["x-pingtalk-filename"] || "");
        } catch (error) {
            request.resume();
            return sendJson(request, response, 400, { error: "The attachment name or chat is invalid." });
        }
        fileName = fileName.replace(/\\/g, "/").split("/").pop().replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
        if (!fileName) fileName = "download";

        let contact;
        try {
            contact = findContact(username, contactId);
            if (!contact || !["user", "group", "saved", "note"].includes(contact.kind)) {
                request.resume();
                return sendJson(request, response, 404, { error: "This chat cannot receive files." });
            }
            if (contact.kind === "user") {
                const blocks = readBlocks();
                const usernameKey = username.toLowerCase();
                if (hasBlocked(blocks, usernameKey, contact.usernameKey) || hasBlocked(blocks, contact.usernameKey, usernameKey)) {
                    request.resume();
                    return sendJson(request, response, 403, { error: "You cannot send files to this contact right now." });
                }
            }
        } catch (error) {
            request.resume();
            return sendJson(request, response, 500, { error: "The attachment could not be saved." });
        }

        let fileContents;
        try { fileContents = await readUploadBody(request, 10 * 1024 * 1024); }
        catch (error) { return sendJson(request, response, error.status || 400, { error: error.message || "The file could not be uploaded." }); }
        if (!fileContents.length) return sendJson(request, response, 400, { error: "The selected file is empty." });

        let attachmentId = "";
        let messageSaved = false;
        try {
            attachmentId = crypto.randomBytes(16).toString("hex");
            const attachment = {
                id: attachmentId,
                name: fileName,
                mimeType: imageTypeFor(fileContents),
                size: fileContents.length
            };
            const filePath = path.join(uploadsFolder, attachmentId);
            fs.writeFileSync(filePath, fileContents, { mode: 0o600, flag: "wx" });

            const allMessages = readMessages();
            const key = conversationKey(username, contact);
            if (!Array.isArray(allMessages[key])) allMessages[key] = [];
            allMessages[key].push({
                id: crypto.randomBytes(16).toString("hex"),
                from: username.toLowerCase(),
                fromName: username,
                text: "Shared a file",
                attachment: attachment,
                createdAt: new Date().toISOString()
            });
            writeMessages(allMessages);
            messageSaved = true;
            notifyMessageStreams(key, allMessages[key]);
            return sendJson(request, response, 200, { messages: messagesForClient(allMessages[key], username) });
        } catch (error) {
            if (attachmentId && !messageSaved) deleteAttachmentFile(attachmentId);
            return sendJson(request, response, 500, { error: "The attachment could not be saved." });
        }
    }

    if (route === "/api/messages/stream" && request.method === "GET") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });

        const contactId = new URL(request.url, "http://localhost").searchParams.get("contact") || "";
        try {
            const contact = contactId ? findContact(username, contactId) : null;
            if (contactId && !contact) return sendJson(request, response, 404, { error: "Contact not found." });

            const allMessages = readMessages();
            const key = contact ? conversationKey(username, contact) : "*";
            const headers = Object.assign(securityHeaders(request), {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no"
            });
            response.writeHead(200, headers);
            response.write("retry: 1000\n\n");

            const stream = { response: response, username: username, key: key, contact: contact, global: !contact };
            messageStreams.add(stream);
            if (contact) sendStreamUpdate(stream, allMessages[key] || [], contact);

            const heartbeat = setInterval(function() {
                try { response.write(": ping\n\n"); }
                catch (error) { clearInterval(heartbeat); messageStreams.delete(stream); }
            }, 20000);
            heartbeat.unref();

            request.on("close", function() {
                clearInterval(heartbeat);
                messageStreams.delete(stream);
            });
            return;
        } catch (error) {
            return sendJson(request, response, 500, { error: "Live messages are unavailable." });
        }
    }

    if (route === "/api/messages" && request.method === "POST") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON form data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send valid message data." }); }

        const contactId = typeof data.contactId === "string" ? data.contactId : "";
        const text = typeof data.text === "string" ? data.text.trim() : "";
        if (!text || text.length > 2000) return sendJson(request, response, 400, { error: "Messages must contain 1-2000 characters." });

        try {
            const contact = findContact(username, contactId);
            if (!contact) return sendJson(request, response, 404, { error: "Contact not found." });

            if (contact.kind === "user") {
                const blocks = readBlocks();
                const usernameKey = username.toLowerCase();
                if (hasBlocked(blocks, usernameKey, contact.usernameKey) || hasBlocked(blocks, contact.usernameKey, usernameKey)) {
                    return sendJson(request, response, 403, { error: "You cannot message this contact right now." });
                }
            }

            const allMessages = readMessages();
            const key = conversationKey(username, contact);
            if (!Array.isArray(allMessages[key])) allMessages[key] = [];
            allMessages[key].push({ id: crypto.randomBytes(16).toString("hex"), from: username.toLowerCase(), fromName: username, text: text, createdAt: new Date().toISOString() });

            if (contact.kind === "bot") {
                allMessages[key].push({ id: crypto.randomBytes(16).toString("hex"), from: "bot", fromName: "Pingtalk Bot", text: botReply(text), createdAt: new Date().toISOString() });
            }

            writeMessages(allMessages);
            notifyMessageStreams(key, allMessages[key]);
            return sendJson(request, response, 200, { messages: messagesForClient(allMessages[key], username) });
        } catch (error) {
            return sendJson(request, response, 500, { error: "Message could not be saved." });
        }
    }

    if (route === "/api/messages" && request.method === "DELETE") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON form data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send valid delete data." }); }

        const contactId = typeof data.contactId === "string" ? data.contactId : "";
        const messageId = typeof data.messageId === "string" ? data.messageId : "";
        if (!/^[a-f0-9]{32}$/i.test(messageId)) {
            return sendJson(request, response, 400, { error: "Message ID is invalid." });
        }

        try {
            const contact = findContact(username, contactId);
            if (!contact) return sendJson(request, response, 404, { error: "Contact not found." });

            const allMessages = readMessages();
            const key = conversationKey(username, contact);
            const conversation = allMessages[key] || [];
            const messageIndex = conversation.findIndex(function(message) {
                return message.id === messageId && message.from === username.toLowerCase();
            });
            if (messageIndex === -1) return sendJson(request, response, 404, { error: "You can only delete your own messages." });

            const removedMessage = conversation.splice(messageIndex, 1)[0];
            allMessages[key] = conversation;
            writeMessages(allMessages);
            if (removedMessage.attachment) deleteAttachmentFile(removedMessage.attachment.id);
            notifyMessageStreams(key, conversation);
            return sendJson(request, response, 200, { messages: messagesForClient(conversation, username) });
        } catch (error) {
            return sendJson(request, response, 500, { error: "Message could not be deleted." });
        }
    }

    if (route === "/api/messages" && request.method === "PATCH") {
        const username = currentUser(request);
        if (!username) return sendJson(request, response, 401, { error: "You are not logged in." });
        if (!isSameOrigin(request)) return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
            return sendJson(request, response, 415, { error: "JSON form data is required." });
        }

        let data;
        try { data = await readBody(request); }
        catch (error) { return sendJson(request, response, 400, { error: "Please send valid edit data." }); }

        const contactId = typeof data.contactId === "string" ? data.contactId : "";
        const messageId = typeof data.messageId === "string" ? data.messageId : "";
        const text = typeof data.text === "string" ? data.text.trim() : "";
        if (!/^[a-f0-9]{32}$/i.test(messageId)) {
            return sendJson(request, response, 400, { error: "Message ID is invalid." });
        }
        if (!text || text.length > 2000) {
            return sendJson(request, response, 400, { error: "Messages must contain 1-2000 characters." });
        }

        try {
            const contact = findContact(username, contactId);
            if (!contact) return sendJson(request, response, 404, { error: "Contact not found." });

            const allMessages = readMessages();
            const key = conversationKey(username, contact);
            const conversation = allMessages[key] || [];
            const message = conversation.find(function(item) {
                return item.id === messageId && item.from === username.toLowerCase();
            });
            if (!message) return sendJson(request, response, 404, { error: "You can only edit your own messages." });

            message.text = text;
            message.editedAt = new Date().toISOString();
            allMessages[key] = conversation;
            writeMessages(allMessages);
            notifyMessageStreams(key, conversation);
            return sendJson(request, response, 200, { messages: messagesForClient(conversation, username) });
        } catch (error) {
            return sendJson(request, response, 500, { error: "Message could not be updated." });
        }
    }

    if (route === "/api/logout" && request.method === "POST") {
        if (!isSameOrigin(request)) {
            return sendJson(request, response, 403, { error: "Request origin is not allowed." });
        }
        const token = sessionToken(request);
        if (token) sessions.delete(tokenDigest(token));
        saveSessions();
        return sendJson(request, response, 200, { ok: true }, sessionCookie(request, "", 0));
    }

    if ((route !== "/api/login" && route !== "/api/signup") || request.method !== "POST") {
        return sendJson(request, response, 404, { error: "API route not found." });
    }

    if (!isSameOrigin(request)) {
        return sendJson(request, response, 403, { error: "Request origin is not allowed." });
    }

    if (!(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
        return sendJson(request, response, 415, { error: "JSON form data is required." });
    }

    if (tooManyAuthAttempts(request)) {
        return sendJson(request, response, 429, { error: "Too many attempts. Try again in a few minutes." });
    }

    let data;
    try { data = await readBody(request); }
    catch (error) { recordAuthAttempt(request); return sendJson(request, response, 400, { error: "Please send valid form data." }); }

    const username = typeof data.username === "string" ? data.username.trim() : "";
    const usernameKey = username.toLowerCase();
    const pin = typeof data.pin === "string" ? data.pin : "";

    if (!/^[a-zA-Z0-9_]{3,32}$/.test(username)) {
        recordAuthAttempt(request);
        return sendJson(request, response, 400, { error: "Username must be 3-32 letters, numbers, or underscores." });
    }
    if (!/^\d{8,12}$/.test(pin)) {
        recordAuthAttempt(request);
        return sendJson(request, response, 400, { error: "PIN must contain 8-12 digits." });
    }

    let users;
    try { users = readUsers(); }
    catch (error) {
        console.error("Account storage read failed:", error && error.stack ? error.stack : error);
        return sendJson(request, response, 500, { error: "Account storage is unavailable." });
    }

    const user = users.find(function(item) { return item.usernameKey === usernameKey; });

    if (route === "/api/signup") {
        if (user || typeof data.confirmPin !== "string" || pin !== data.confirmPin) {
            recordAuthAttempt(request);
            return sendJson(request, response, 400, { error: "Unable to create an account with those details." });
        }

        const salt = crypto.randomBytes(16).toString("hex");
        const pinHash = await makeHash(pin, salt);
        users.push({ username: username, usernameKey: usernameKey, salt: salt, pinHash: pinHash, hashVersion: 2, createdAt: new Date().toISOString() });
        writeUsers(users);
    } else {
        if (!user || !(await checkPin(pin, user))) {
            recordAuthAttempt(request);
            return sendJson(request, response, 401, { error: "Username or PIN is incorrect." });
        }
        if (user.hashVersion !== 2) {
            user.pinHash = await makeHash(pin, user.salt);
            user.hashVersion = 2;
            writeUsers(users);
        }
    }

    clearAuthAttempts(request);
    const accountName = user ? user.username : username;
    const token = startSession(accountName);
    const cookie = sessionCookie(request, token, sessionLength / 1000);
    return sendJson(request, response, 200, { ok: true, user: publicUser(accountName) }, cookie);
}

function serveFile(request, response, fileName) {
    const types = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".zip": "application/zip",
        ".txt": "text/plain; charset=utf-8",
        ".apk": "application/vnd.android.package-archive",
        ".wav": "audio/wav"
    };
    const headers = Object.assign(securityHeaders(request), {
        "Content-Type": types[path.extname(fileName)] || "application/octet-stream",
        "Cache-Control": fileName === "background.png" ? "public, max-age=86400, immutable" : fileName.endsWith(".js") ? "public, max-age=3600" : "no-store"
    });

    if (sea && sea.isSea()) {
        let fileContents;
        try { fileContents = Buffer.from(sea.getAsset(fileName)); }
        catch (error) { fileContents = null; }
        if (fileContents) {
            headers["Content-Length"] = fileContents.length;
            response.writeHead(200, headers);
            return response.end(fileContents);
        }
    }

    let filePath;
    let fileInfo;
    try {
        const fileFolder = sea && sea.isSea() ? path.dirname(process.execPath) : siteFolder;
        filePath = path.join(fileFolder, fileName);
        fileInfo = fs.statSync(filePath);
        if (!fileInfo.isFile()) throw new Error("Not a file");
    } catch (error) {
        response.writeHead(404, securityHeaders(request));
        return response.end("Not found");
    }

    headers["Content-Length"] = fileInfo.size;
    response.writeHead(200, headers);
    const fileStream = fs.createReadStream(filePath);
    fileStream.on("error", function(error) { response.destroy(error); });
    fileStream.pipe(response);
}

const staticFiles = {
    "/": "index.html",
    "/index.html": "index.html",
    "/pingtalk-full-project.zip": "pingtalk-full-project.zip",
    "/main-contacts.html": "main-contacts.html",
    "/auth.js": "auth.js",
    "/contacts.js": "contacts.js",
    "/server.js": "server.js",
    "/package.json": "package.json",
    "/source-readme.txt": "source-readme.txt",
    "/pingtalk-web-source.zip": "pingtalk-web-source.zip",
    "/Pingtalk.exe": "Pingtalk.exe",
    "/Pingtalk-local.exe": "Pingtalk-local.exe",
    "/Pingtalk.apk": "Pingtalk.apk",
    "/Pingtalk-macos.zip": "Pingtalk-macos.zip",
    "/background.png": "background.png",
    "/incoming.wav": "incoming.wav",
    "/outgoing.wav": "outgoing.wav",
    "/pingtalk-logo.svg": "pingtalk-logo.svg",
    "/pingtalk-logo.png": "pingtalk-logo.png",
    "/pingdrop-logo.svg": "pingtalk-logo.svg",
    "/pingdrop-logo.png": "pingtalk-logo.png"
};

const server = http.createServer(async function(request, response) {
    const route = new URL(request.url, "http://localhost").pathname;

    if (route.startsWith("/api/")) return handleApi(request, response, route);
    if (route === "/main-contacts.html" && !currentUser(request)) {
        const headers = Object.assign(securityHeaders(request), { Location: "/index.html", "Cache-Control": "no-store" });
        response.writeHead(302, headers);
        return response.end();
    }
    if (request.method !== "GET" || !staticFiles[route]) {
        response.writeHead(404, securityHeaders(request));
        return response.end("Not found");
    }

    return serveFile(request, response, staticFiles[route]);
});

function startServer() {
    prepareUserFile();
    loadSessions();
    server.once("error", function(error) {
        if (error.code === "EADDRINUSE") {
            console.error("Pingtalk could not start because " + host + ":" + port + " is already in use.");
            console.error("Close the other server, or use the existing server instead of starting a second one.");
        } else {
            console.error("Pingtalk could not start: " + error.message);
        }
        process.exitCode = 1;
    });
    server.listen(port, host, function() {
        console.log("Pingtalk is running at http://" + host + ":" + port);
        console.log("Health check: http://" + host + ":" + port + "/api/health");
    });
    return server;
}

prepareUserFile();
loadSessions();
if (require.main === module) startServer();

module.exports = {
    handleApi: handleApi,
    readMessages: readMessages,
    startSession: startSession,
    writeMessages: writeMessages,
    startServer: startServer
};
