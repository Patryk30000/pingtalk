let contacts = [];
let currentContact = null;
let groupForMemberEdit = null;
let messageStream = null;
let notificationStream = null;
let pollTimer = null;
let lastMessageSignature = "";
let expiryTimer = null;
let knownMessageIds = new Set();
let knownMessageIdsByContact = new Map();
let audioContext = null;
let notificationTimer = null;
let signedInUsername = "";
let messageRequestSequence = 0;
let pollInFlight = false;

const contactList = document.getElementById("contacts");
const search = document.getElementById("search");
const messages = document.getElementById("messages");
const chatStatus = document.getElementById("chatStatus");
const notificationButton = document.getElementById("notificationButton");
const notificationStatus = document.getElementById("notificationStatus");

function sessionExpired() {
    chatStatus.textContent = "Your session expired. Returning to login...";
    if (!expiryTimer) {
        expiryTimer = setTimeout(function() { window.location.replace("index.html?expired=1"); }, 800);
    }
}

async function confirmSession() {
    const response = await fetch("/api/me", { cache: "no-store" });
    if (!response.ok) {
        sessionExpired();
        return false;
    }

    const user = await response.json();
    if (user.username !== signedInUsername) {
        chatStatus.textContent = "This tab is now using " + user.username + "'s session. Use a separate browser profile or 127.0.0.1 for the other account.";
        return false;
    }
    return true;
}

function setChatStatus(message) {
    if (currentContact && currentContact.kind === "user" && currentContact.blocked) {
        chatStatus.textContent = "You blocked " + currentContact.name + ". Unblock them to send messages.";
        return;
    }
    chatStatus.textContent = message;
}

function updateMessageAvailability() {
    const form = document.getElementById("messageForm");
    const blocked = Boolean(currentContact && currentContact.kind === "user" && currentContact.blocked);
    form.querySelectorAll("input, button").forEach(function(control) { control.disabled = blocked; });
}

async function changeContactBlock(contact, button) {
    if (!(await confirmSession())) return;
    const shouldBlock = !contact.blocked;
    button.disabled = true;
    try {
        const response = await fetch("/api/blocks", {
            method: shouldBlock ? "POST" : "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contactId: contact.id })
        });
        const result = await response.json();
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "Block setting could not be saved");

        contacts = result.contacts || contacts;
        if (currentContact && currentContact.id === contact.id) {
            currentContact = contacts.find(function(item) { return item.id === contact.id; }) || currentContact;
            updateMessageAvailability();
            setChatStatus(shouldBlock ? "Contact blocked." : "Contact unblocked.");
        }
        showContacts();
    } catch (error) {
        chatStatus.textContent = "Could not update block: " + error.message;
        button.disabled = false;
    }
}

function showContacts() {
    contactList.innerHTML = "";
    const searchText = search.value.toLowerCase();

    contacts.forEach(function(contact, index) {
        if (!contact.name.toLowerCase().includes(searchText)) return;

        const row = document.createElement("div");
        row.className = "contact";

        const circle = document.createElement("div");
        circle.className = "circle";
        circle.style.background = ["#ff8120", "#ffeb00", "#20b34b"][index % 3];

        const label = document.createElement("span");
        label.textContent = contact.name;

        const button = document.createElement("button");
        button.textContent = "Message";
        button.onclick = function() { openChat(contact); };

        const actions = document.createElement("div");
        actions.className = "contact-actions";
        actions.appendChild(button);
        if (contact.kind === "user") {
            const blockButton = document.createElement("button");
            blockButton.className = "block-contact";
            blockButton.textContent = contact.blocked ? "Unblock" : "Block";
            blockButton.setAttribute("aria-label", (contact.blocked ? "Unblock " : "Block ") + contact.name);
            blockButton.onclick = function() { changeContactBlock(contact, blockButton); };
            actions.appendChild(blockButton);
        }
        if (contact.kind === "group" && contact.canManage) {
            const addPeopleButton = document.createElement("button");
            addPeopleButton.textContent = "Add people";
            addPeopleButton.setAttribute("aria-label", "Add people to " + contact.name);
            addPeopleButton.onclick = function() {
                groupForMemberEdit = contact;
                document.getElementById("groupMemberTitle").textContent = "Add people to " + contact.name;
                document.getElementById("groupMemberForm").hidden = false;
                document.getElementById("groupMemberUsername").focus();
            };
            actions.appendChild(addPeopleButton);
        }
        row.append(circle, label, actions);
        contactList.appendChild(row);
    });
}

function showMessages(list, notifyIncoming) {
    if (notifyIncoming) {
        const newMessages = list.filter(function(message) {
            return message.from !== "me" && !knownMessageIds.has(message.id);
        });
        if (newMessages.length) {
            const latest = newMessages[newMessages.length - 1];
            const sender = currentContact && currentContact.kind === "group"
                ? (latest.fromName || "Group member") + " in " + currentContact.name
                : undefined;
            notifyIncomingMessage(latest, sender);
        }
    }

    knownMessageIds = new Set(list.map(function(message) { return message.id; }));
    if (currentContact) knownMessageIdsByContact.set(currentContact.id, knownMessageIds);
    const signature = JSON.stringify(list);
    if (signature === lastMessageSignature) return;
    lastMessageSignature = signature;
    messages.innerHTML = "";
    if (!list.length) {
        const empty = document.createElement("p");
        empty.textContent = "No messages yet. Send the first one.";
        messages.appendChild(empty);
    }
    list.forEach(function(message) {
        const line = document.createElement("div");
        line.className = "message-line " + (message.from === "me" ? "mine" : "theirs");

        const bubble = document.createElement("p");
        let senderName = "You";
        if (message.from !== "me") {
            senderName = currentContact.kind === "group" ? (message.fromName || "Group member") : currentContact.name;
        }
        bubble.textContent = senderName + ": " + message.text;
        line.appendChild(bubble);

        if (message.from === "me") {
            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "delete-message";
            deleteButton.textContent = "Delete";
            deleteButton.onclick = function() { deleteMessage(message.id); };
            line.appendChild(deleteButton);
        }

        messages.appendChild(line);
    });
    messages.scrollTop = messages.scrollHeight;
}

async function loadMessages(notifyIncoming) {
    if (!currentContact) return;
    const contactId = currentContact.id;
    const requestId = ++messageRequestSequence;
    const response = await fetch("/api/messages?contact=" + encodeURIComponent(contactId), { cache: "no-store" });
    if (response.status === 401) sessionExpired();
    const result = await response.json().catch(function() { return {}; });
    if (!response.ok) throw new Error(result.error || "Messages could not be loaded");
    if (!currentContact || currentContact.id !== contactId || requestId !== messageRequestSequence) return;
    showMessages(result.messages || [], Boolean(notifyIncoming));
}

function playNotificationSound() {
    if (!audioContext) return;
    try {
        const oscillator = audioContext.createOscillator();
        const volume = audioContext.createGain();
        oscillator.frequency.value = 880;
        volume.gain.setValueAtTime(0.0001, audioContext.currentTime);
        volume.gain.exponentialRampToValueAtTime(0.12, audioContext.currentTime + 0.02);
        volume.gain.exponentialRampToValueAtTime(0.0001, audioContext.currentTime + 0.24);
        oscillator.connect(volume);
        volume.connect(audioContext.destination);
        oscillator.start();
        oscillator.stop(audioContext.currentTime + 0.25);
    } catch (error) {}
}

function notifyIncomingMessage(message, contactName) {
    const sender = contactName || (currentContact && currentContact.name) || "Pingtalk";
    notificationStatus.textContent = "New message from " + sender + ": " + message.text;
    if (notificationTimer) clearTimeout(notificationTimer);
    notificationTimer = setTimeout(function() {
        notificationStatus.textContent = "";
    }, 8000);
    playNotificationSound();
    if ("Notification" in window && Notification.permission === "granted") {
        try {
            new Notification(sender + " sent a message", {
                body: message.text,
                tag: "pingtalk-message-" + message.id
            });
        } catch (error) {}
    }
}

async function enableNotifications() {
    if (!("Notification" in window)) {
        notificationStatus.textContent = "This browser does not support notifications.";
        return;
    }

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!audioContext && AudioContextClass) audioContext = new AudioContextClass();
    if (audioContext) await audioContext.resume();
    const permission = await Notification.requestPermission();
    if (permission === "granted") {
        notificationButton.textContent = "Notifications enabled";
        notificationStatus.textContent = "Windows notifications and sound are on.";
        playNotificationSound();
    } else {
        notificationStatus.textContent = "Notifications were blocked in the browser.";
    }
}

async function deleteMessage(messageId) {
    if (!currentContact) return;
    if (!(await confirmSession())) return;
    setChatStatus("Deleting...");

    try {
        const response = await fetch("/api/messages", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contactId: currentContact.id, messageId: messageId })
        });
        const result = await response.json();
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "Message could not be deleted");
        await loadMessages(false);
        setChatStatus("Message deleted");
    } catch (error) {
        setChatStatus("Could not delete: " + error.message);
    }
}

function stopLiveUpdates() {
    stopCurrentLiveUpdates();
    if (notificationStream) {
        notificationStream.close();
        notificationStream = null;
    }
}

function stopCurrentLiveUpdates() {
    if (messageStream) {
        messageStream.close();
        messageStream = null;
    }
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
}

function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(function() {
        if (!currentContact) return;
        // Keep the visible conversation authoritative even if a proxy delays SSE.
        if (pollInFlight) return;
        pollInFlight = true;
        loadMessages(!window.EventSource).catch(function(error) {
            if (currentContact) setChatStatus("Sync failed: " + error.message);
        }).finally(function() { pollInFlight = false; });
    }, 1000);
}

function startLiveUpdates() {
    if (!window.EventSource) {
        startPolling();
        return;
    }

    messageStream = new EventSource("/api/messages/stream?contact=" + encodeURIComponent(currentContact.id));
    messageStream.onmessage = function(event) {
        try {
            JSON.parse(event.data);
            loadMessages(true).catch(function() {});
            setChatStatus("Live · messages are saved on the server.");
        } catch (error) {}
    };
    messageStream.onerror = function() {
        if (!messageStream) return;
        messageStream.close();
        messageStream = null;
        setChatStatus("Live connection paused · checking for messages...");
        startPolling();
    };
}

function startGlobalNotifications() {
    if (!window.EventSource || notificationStream) return;

    notificationStream = new EventSource("/api/messages/stream");
    notificationStream.onmessage = function(event) {
        try {
            const result = JSON.parse(event.data);
            if (!result.contact) return;

            const contactId = result.contact.id;
            const known = knownMessageIdsByContact.get(contactId) || new Set();
            const newMessages = (result.messages || []).filter(function(message) {
                return message.from !== "me" && !known.has(message.id);
            });
            knownMessageIdsByContact.set(contactId, new Set((result.messages || []).map(function(message) { return message.id; })));

            if (newMessages.length) {
                const latest = newMessages[newMessages.length - 1];
                const sender = result.contact.kind === "group"
                    ? (latest.fromName || "Group member") + " in " + result.contact.name
                    : result.contact.name;
                notifyIncomingMessage(latest, sender);
            }
            if (currentContact && currentContact.id === contactId) {
                loadMessages(false).catch(function() {});
            }
        } catch (error) {}
    };
    notificationStream.onerror = function() {
        if (!notificationStream) return;
        notificationStream.close();
        notificationStream = null;
    };
}

function openChat(contact) {
    stopCurrentLiveUpdates();
    messageRequestSequence++;
    currentContact = contact;
    knownMessageIds = new Set();
    lastMessageSignature = "";
    document.getElementById("messageForm").hidden = false;
    updateMessageAvailability();
    document.getElementById("chatName").textContent = contact.kind === "group"
        ? "Group chat: " + contact.name
        : "Chat with " + contact.name;
    setChatStatus("Connecting live chat...");
    if (window.EventSource) {
        startLiveUpdates();
        startPolling();
    } else {
        loadMessages().then(function() {
            setChatStatus("Messages are saved on the server.");
        }).catch(function() {
            setChatStatus("Messages could not be loaded. Restart the server and try again.");
        });
        startPolling();
    }
}

search.oninput = showContacts;

document.getElementById("showGroupForm").onclick = function() {
    const form = document.getElementById("createGroupForm");
    form.hidden = !form.hidden;
    if (!form.hidden) document.getElementById("groupName").focus();
};

document.getElementById("createGroupForm").onsubmit = async function(event) {
    event.preventDefault();
    if (!(await confirmSession())) return;
    const input = document.getElementById("groupName");
    const name = input.value.trim();
    if (!name) return;

    const button = event.target.querySelector("button[type=submit]");
    button.disabled = true;
    chatStatus.textContent = "Creating group...";
    try {
        const response = await fetch("/api/groups", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: name })
        });
        const result = await response.json();
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "Group could not be created");
        contacts = result.contacts || contacts;
        input.value = "";
        event.target.hidden = true;
        showContacts();
        const group = contacts.find(function(contact) { return contact.id === "group:" + result.groupId; });
        if (group) openChat(group);
    } catch (error) {
        chatStatus.textContent = "Could not create group: " + error.message;
    } finally {
        button.disabled = false;
    }
};

document.getElementById("groupMemberForm").onsubmit = async function(event) {
    event.preventDefault();
    if (!groupForMemberEdit || !(await confirmSession())) return;
    const input = document.getElementById("groupMemberUsername");
    const username = input.value.trim();
    if (!username) return;

    const button = event.target.querySelector("button[type=submit]");
    button.disabled = true;
    try {
        const response = await fetch("/api/groups/" + encodeURIComponent(groupForMemberEdit.id.slice(6)) + "/members", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: username })
        });
        const result = await response.json();
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "Group member could not be added");

        contacts = result.contacts || contacts;
        groupForMemberEdit = contacts.find(function(contact) { return contact.id === groupForMemberEdit.id; }) || groupForMemberEdit;
        if (currentContact && currentContact.id === groupForMemberEdit.id) currentContact = groupForMemberEdit;
        input.value = "";
        showContacts();
        chatStatus.textContent = result.addedUsername + " was added to " + result.groupName + ".";
    } catch (error) {
        chatStatus.textContent = "Could not add group member: " + error.message;
    } finally {
        button.disabled = false;
    }
};

document.getElementById("addForm").onsubmit = async function(event) {
    event.preventDefault();
    if (!(await confirmSession())) return;
    const input = document.getElementById("newName");
    const username = input.value.trim();
    if (!username) return;

    const button = event.target.querySelector("button");
    button.disabled = true;
    chatStatus.textContent = "Adding contact...";
    try {
        const response = await fetch("/api/contacts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: username })
        });
        const result = await response.json();
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "Contact could not be added");

        contacts = result.contacts || contacts;
        input.value = "";
        search.value = "";
        showContacts();
        const addedContact = contacts.find(function(contact) {
            return contact.kind === "user" && contact.name.toLowerCase() === username.toLowerCase();
        });
        if (addedContact) openChat(addedContact);
    } catch (error) {
        chatStatus.textContent = "Could not add contact: " + error.message;
    } finally {
        button.disabled = false;
    }
};

document.getElementById("messageForm").onsubmit = async function(event) {
    event.preventDefault();
    if (!currentContact) return;
    if (!(await confirmSession())) return;

    const input = document.getElementById("message");
    const text = input.value.trim();
    if (!text || text.length > 2000) return;

    const button = event.target.querySelector("button");
    button.disabled = true;
    setChatStatus("Sending...");
    try {
        const response = await fetch("/api/messages", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contactId: currentContact.id, text: text })
        });
        const result = await response.json();
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "Message could not be sent");
        input.value = "";
        await loadMessages(false);
        setChatStatus("Delivered");
    } catch (error) {
        setChatStatus("Could not send: " + error.message);
    } finally {
        updateMessageAvailability();
    }
};

async function loadBootstrap() {
    const response = await fetch("/api/bootstrap", { cache: "no-store" });
    if (response.status === 401) sessionExpired();
    if (!response.ok) throw new Error("Not signed in");

    const result = await response.json();
    signedInUsername = result.user.username;
    document.getElementById("userName").textContent = signedInUsername;
    contacts = result.contacts || [];
    showContacts();
}

loadBootstrap()
    .then(function() {
        startGlobalNotifications();
    })
    .catch(function() {
        window.location.replace("index.html");
    });

document.getElementById("logout").onclick = function() {
    stopLiveUpdates();
    fetch("/api/logout", { method: "POST" })
        .finally(function() { window.location.replace("index.html"); });
};

notificationButton.onclick = function() {
    enableNotifications().catch(function() {
        notificationStatus.textContent = "Notifications could not be enabled.";
    });
};

if ("Notification" in window && Notification.permission === "granted") {
    notificationButton.textContent = "Enable notification sound";
    notificationStatus.textContent = "Windows notifications are enabled. Click the button once to unlock sound.";
}

window.addEventListener("beforeunload", stopLiveUpdates);
