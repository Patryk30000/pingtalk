let contacts = [];
let currentContact = null;
let groupForMemberEdit = null;
let groupSidebarDismissed = false;
let messageStream = null;
let notificationStream = null;
let callStream = null;
let activeCall = null;
let callSound = null;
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
const groupSidebar = document.getElementById("groupSidebar");
const groupMembersList = document.getElementById("groupMembers");

function updateGroupSidebar() {
    if (!currentContact || currentContact.kind !== "group" || groupSidebarDismissed) {
        groupSidebar.hidden = true;
        return;
    }

    const members = currentContact.members || [];
    document.getElementById("groupSidebarTitle").textContent = "People in this group (" + members.length + ")";
    groupMembersList.innerHTML = "";
    members.forEach(function(member) {
        const row = document.createElement("div");
        row.className = "group-member";
        const name = document.createElement("span");
        name.textContent = member.username;
        row.appendChild(name);
        if (member.isOwner) {
            const badge = document.createElement("small");
            badge.textContent = "Creator";
            row.appendChild(badge);
        }
        groupMembersList.appendChild(row);
    });
    groupSidebar.hidden = false;
}

async function refreshContacts() {
    const response = await fetch("/api/contacts", { cache: "no-store" });
    if (response.status === 401) sessionExpired();
    if (!response.ok) throw new Error("Contacts could not be refreshed.");
    const result = await response.json();
    contacts = result.contacts || [];
    if (currentContact) {
        const updatedContact = contacts.find(function(contact) { return contact.id === currentContact.id; });
        if (updatedContact) currentContact = updatedContact;
    }
    showContacts();
    updateGroupSidebar();
}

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
    document.getElementById("attachButton").hidden = !currentContact || currentContact.kind === "bot";
    form.querySelectorAll("input, button").forEach(function(control) { control.disabled = blocked; });
    updateCallButtons();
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

function handleGroupRemoval(result) {
    if (!result || !result.deletedGroupId) return false;
    const contactId = "group:" + result.deletedGroupId;
    contacts = contacts.filter(function(contact) { return contact.id !== contactId; });
    knownMessageIdsByContact.delete(contactId);
    showContacts();

    if (groupForMemberEdit && groupForMemberEdit.id === contactId) {
        groupForMemberEdit = null;
        document.getElementById("groupMemberForm").hidden = true;
    }
    if (currentContact && currentContact.id === contactId) {
        stopCurrentLiveUpdates();
        messageRequestSequence++;
        currentContact = null;
        knownMessageIds = new Set();
        lastMessageSignature = "";
        messages.innerHTML = "";
        document.getElementById("messageForm").hidden = true;
        document.getElementById("chatName").textContent = "Select a contact";
        chatStatus.textContent = result.action === "left" ? "You left the group." : "This group was deleted.";
    }
    updateGroupSidebar();
    return true;
}

async function removeGroup(contact, button) {
    const isOwner = Boolean(contact.canManage);
    const prompt = isOwner
        ? "Delete " + contact.name + " and all its messages for everyone?"
        : "Leave " + contact.name + "?";
    if (!window.confirm(prompt) || !(await confirmSession())) return;

    button.disabled = true;
    try {
        const response = await fetch("/api/groups/" + encodeURIComponent(contact.id.slice(6)), { method: "DELETE" });
        const result = await response.json();
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "The group could not be removed");
        result.deletedGroupId = result.groupId;
        handleGroupRemoval(result);
    } catch (error) {
        chatStatus.textContent = "Could not remove group: " + error.message;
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
        if (contact.kind === "group") {
            const removeGroupButton = document.createElement("button");
            removeGroupButton.textContent = contact.canManage ? "Delete group" : "Leave group";
            removeGroupButton.onclick = function() { removeGroup(contact, removeGroupButton); };
            actions.appendChild(removeGroupButton);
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
        bubble.textContent = senderName + ": " + (message.text || "");
        if (message.attachment && /^[a-f0-9]{32}$/i.test(message.attachment.id || "")) {
            const attachment = message.attachment;
            const attachmentLink = document.createElement("a");
            attachmentLink.className = "attachment-link";
            attachmentLink.href = "/api/attachments/" + encodeURIComponent(attachment.id);
            attachmentLink.download = attachment.name || "download";
            attachmentLink.textContent = "📎 " + (attachment.name || "Download file") + " (" + formatAttachmentSize(attachment.size) + ")";
            bubble.appendChild(document.createElement("br"));
            bubble.appendChild(attachmentLink);

            if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(attachment.mimeType)) {
                const preview = document.createElement("img");
                preview.className = "message-image";
                preview.src = attachmentLink.href;
                preview.alt = attachment.name || "Shared image";
                preview.loading = "lazy";
                preview.decoding = "async";
                bubble.appendChild(document.createElement("br"));
                bubble.appendChild(preview);
            }
        }
        line.appendChild(bubble);

        if (message.editedAt) {
            const editedLabel = document.createElement("small");
            editedLabel.className = "edited-message";
            editedLabel.textContent = "Edited";
            line.appendChild(editedLabel);
        }

        if (message.from === "me") {
            const actions = document.createElement("div");
            actions.className = "message-actions";

            const editButton = document.createElement("button");
            editButton.type = "button";
            editButton.className = "edit-message";
            editButton.textContent = "Edit";
            editButton.onclick = function() { beginMessageEdit(message, line); };
            actions.appendChild(editButton);

            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "delete-message";
            deleteButton.textContent = "Delete";
            deleteButton.onclick = function() { deleteMessage(message.id); };
            actions.appendChild(deleteButton);
            line.appendChild(actions);
        }

        messages.appendChild(line);
    });
    messages.scrollTop = messages.scrollHeight;
}

function formatAttachmentSize(size) {
    const bytes = Number(size) || 0;
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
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
    const preview = message.attachment ? "📎 " + (message.attachment.name || "Shared a file") : message.text;
    notificationStatus.textContent = "New message from " + sender + ": " + preview;
    if (notificationTimer) clearTimeout(notificationTimer);
    notificationTimer = setTimeout(function() {
        notificationStatus.textContent = "";
    }, 8000);
    playNotificationSound();
    if ("Notification" in window && Notification.permission === "granted") {
        try {
            new Notification(sender + " sent a message", {
                body: preview,
                tag: "pingtalk-message-" + message.id
            });
        } catch (error) {}
    }
}

function callPanelMessage(text) {
    document.getElementById("callPanelStatus").textContent = text;
}

function stopCallSound() {
    if (!callSound) return;
    callSound.pause();
    try { callSound.currentTime = 0; }
    catch (error) {}
    callSound = null;
}

function playCallSound(fileName) {
    stopCallSound();
    const sound = new Audio();
    sound.preload = "none";
    sound.src = "/" + fileName;
    sound.loop = true;
    sound.volume = 0.65;
    callSound = sound;
    const playback = sound.play();
    if (playback && playback.catch) playback.catch(function() {
        if (callSound === sound) notificationStatus.textContent = "Click Enable notification sound once to allow call sounds.";
    });
}

function showCallPanel(title, text, incoming) {
    const panel = document.getElementById("callPanel");
    panel.hidden = false;
    document.getElementById("callTitle").textContent = title;
    callPanelMessage(text);
    document.getElementById("incomingCallButtons").hidden = !incoming;
    document.getElementById("activeCallButtons").hidden = incoming;
    document.getElementById("cameraCallButton").hidden = !activeCall || activeCall.mode !== "video";
    document.getElementById("muteCallButton").textContent = "Mute mic";
    document.getElementById("cameraCallButton").textContent = "Turn camera off";
    updateCallVisuals(activeCall);
    updateScreenShareButton(activeCall);
}

function updateCallVisuals(state) {
    const showVideo = Boolean(state && (state.mode === "video" || state.screenStream || state.remoteSharing));
    const panel = document.getElementById("callPanel");
    panel.classList.toggle("video-mode", showVideo);
    document.getElementById("callVideos").hidden = !showVideo;
    document.getElementById("localVideo").hidden = !state || !(state.mode === "video" || state.screenStream);
}

function updateScreenShareButton(state) {
    const button = document.getElementById("screenShareButton");
    const supported = Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    const available = Boolean(state && state.callId && state.videoSender && supported);
    button.hidden = !available;
    button.disabled = available && (state.sharingChange || (!state.connected && !state.screenStream));
    button.textContent = state && state.screenStream ? "Stop sharing" : "Share screen";
}

async function postCallSignal(callId, type, extra) {
    const response = await fetch("/api/calls/signal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.assign({ callId: callId, type: type }, extra || {}))
    });
    const result = await response.json().catch(function() { return {}; });
    if (response.status === 401) sessionExpired();
    if (!response.ok) throw new Error(result.error || "Call signaling failed");
    return result;
}

function updateCallButtons() {
    const isPrivateChat = Boolean(currentContact && currentContact.kind === "user");
    const available = isPrivateChat && !currentContact.blocked && !activeCall;
    document.getElementById("audioCallButton").hidden = !isPrivateChat;
    document.getElementById("videoCallButton").hidden = !isPrivateChat;
    document.getElementById("audioCallButton").disabled = !available;
    document.getElementById("videoCallButton").disabled = !available;
}

function finishCall(state, message, signalType) {
    if (!state || activeCall !== state) return;
    stopCallSound();
    activeCall = null;
    if (state.peer) {
        state.peer.onicecandidate = null;
        state.peer.ontrack = null;
        state.peer.onconnectionstatechange = null;
        state.peer.close();
    }
    if (state.localStream) state.localStream.getTracks().forEach(function(track) { track.stop(); });
    if (state.screenStream) state.screenStream.getTracks().forEach(function(track) {
        track.onended = null;
        track.stop();
    });
    state.screenStream = null;
    document.getElementById("localVideo").srcObject = null;
    document.getElementById("remoteVideo").srcObject = null;
    document.getElementById("remoteAudio").srcObject = null;
    document.getElementById("callPanel").hidden = true;
    document.getElementById("incomingCallButtons").hidden = true;
    document.getElementById("activeCallButtons").hidden = true;
    updateCallButtons();
    if (message) setChatStatus(message);
    if (signalType && state.callId) {
        postCallSignal(state.callId, signalType).catch(function() {});
    }
}

function finishCallFromEvent(state, reason) {
    const messages = {
        declined: "Call declined.",
        busy: "That person is already in a call.",
        timeout: "No answer. The call ended.",
        blocked: "The call ended because this contact is blocked.",
        hangup: "Call ended."
    };
    finishCall(state, messages[reason] || "Call ended.", null);
}

function flushRemoteCandidates(state) {
    if (!state.peer || !state.peer.remoteDescription) return;
    const candidates = state.pendingRemoteCandidates.splice(0);
    candidates.forEach(function(candidate) {
        state.peer.addIceCandidate(new RTCIceCandidate(candidate)).catch(function() {});
    });
}

function queueLocalCandidate(state, candidate) {
    if (!state.callId || !state.signalsReady) {
        state.pendingLocalCandidates.push(candidate);
        return;
    }
    postCallSignal(state.callId, "ice", { candidate: candidate }).catch(function() {
        if (activeCall === state) callPanelMessage("Call connection is having trouble.");
    });
}

function flushLocalCandidates(state) {
    const candidates = state.pendingLocalCandidates.splice(0);
    candidates.forEach(function(candidate) { queueLocalCandidate(state, candidate); });
}

function configurePeer(state) {
    const peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });
    state.peer = peer;
    state.pendingRemoteCandidates = state.pendingRemoteCandidates || [];
    state.pendingLocalCandidates = state.pendingLocalCandidates || [];
    state.signalsReady = false;
    state.videoSender = null;
    state.localStream.getTracks().forEach(function(track) {
        const sender = peer.addTrack(track, state.localStream);
        if (track.kind === "video") state.videoSender = sender;
    });
    if (state.role === "caller" && state.mode === "audio") {
        state.videoSender = peer.addTransceiver("video", { direction: "sendrecv" }).sender;
    }
    peer.onicecandidate = function(event) {
        if (event.candidate) queueLocalCandidate(state, event.candidate.toJSON());
    };
    peer.ontrack = function(event) {
        const remoteStream = event.streams && event.streams[0] || new MediaStream([event.track]);
        document.getElementById("remoteAudio").srcObject = remoteStream;
        const remoteVideo = document.getElementById("remoteVideo");
        remoteVideo.srcObject = remoteStream;
        remoteVideo.muted = true;
        updateCallVisuals(state);
    };
    peer.onconnectionstatechange = function() {
        if (activeCall !== state) return;
        if (peer.connectionState === "connected") {
            state.connected = true;
            stopCallSound();
            callPanelMessage("Connected");
            updateScreenShareButton(state);
        } else if (peer.connectionState === "disconnected") {
            state.connected = false;
            updateScreenShareButton(state);
            callPanelMessage("Connection interrupted. Trying to reconnect…");
        } else if (peer.connectionState === "failed") {
            callPanelMessage("Could not connect. This network may need a call relay.");
            finishCall(state, "The call could not connect on this network.", "hangup");
        }
    };
    if (state.mode === "video") document.getElementById("localVideo").srcObject = state.localStream;
    updateScreenShareButton(state);
}

async function startScreenShare() {
    const state = activeCall;
    if (!state || state.sharingChange || !state.connected || !state.videoSender || !navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) return;
    state.sharingChange = true;
    updateScreenShareButton(state);
    let screenStream;
    try {
        screenStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
        if (activeCall !== state || !state.connected) {
            screenStream.getTracks().forEach(function(track) { track.stop(); });
            return;
        }
        const screenTrack = screenStream.getVideoTracks()[0];
        if (!screenTrack) throw new Error("No screen video was selected.");
        await state.videoSender.replaceTrack(screenTrack);
        if (activeCall !== state) {
            screenStream.getTracks().forEach(function(track) { track.stop(); });
            return;
        }
        state.screenStream = screenStream;
        document.getElementById("localVideo").srcObject = screenStream;
        screenTrack.onended = function() { stopScreenShare(state); };
        updateCallVisuals(state);
        updateScreenShareButton(state);
        await postCallSignal(state.callId, "screen", { sharing: true });
        callPanelMessage("You are sharing your screen.");
    } catch (error) {
        if (screenStream) {
            if (activeCall === state && state.screenStream === screenStream) {
                state.screenStream = null;
                const cameraTrack = state.localStream && state.localStream.getVideoTracks()[0] || null;
                try { await state.videoSender.replaceTrack(cameraTrack); }
                catch (replaceError) {}
                document.getElementById("localVideo").srcObject = cameraTrack ? state.localStream : null;
                updateCallVisuals(state);
                updateScreenShareButton(state);
                postCallSignal(state.callId, "screen", { sharing: false }).catch(function() {});
            }
            screenStream.getTracks().forEach(function(track) {
                track.onended = null;
                track.stop();
            });
        }
        if (activeCall === state) callPanelMessage(error.name === "NotAllowedError" ? "Screen sharing was cancelled." : "Could not share the screen: " + error.message);
    } finally {
        state.sharingChange = false;
        if (activeCall === state) updateScreenShareButton(state);
    }
}

async function stopScreenShare(state) {
    if (!state || activeCall !== state || state.sharingChange || !state.screenStream) return;
    state.sharingChange = true;
    updateScreenShareButton(state);
    const screenStream = state.screenStream;
    state.screenStream = null;
    screenStream.getTracks().forEach(function(track) {
        track.onended = null;
        track.stop();
    });
    const cameraTrack = state.localStream && state.localStream.getVideoTracks()[0] || null;
    try { await state.videoSender.replaceTrack(cameraTrack); }
    catch (error) { callPanelMessage("Could not stop sharing cleanly."); }
    document.getElementById("localVideo").srcObject = cameraTrack ? state.localStream : null;
    updateCallVisuals(state);
    state.sharingChange = false;
    updateScreenShareButton(state);
    callPanelMessage(state.remoteSharing ? state.peerName + " is sharing their screen." : "Connected");
    postCallSignal(state.callId, "screen", { sharing: false }).catch(function() {});
}

async function beginCall(mode) {
    if (!currentContact || currentContact.kind !== "user" || activeCall) return;
    if (!(await confirmSession())) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) {
        setChatStatus("Calls need a current browser on HTTPS or localhost.");
        return;
    }

    const contact = currentContact;
    const state = {
        callId: "",
        peerName: contact.name,
        mode: mode,
        role: "caller",
        answerReceived: false,
        pendingLocalCandidates: [],
        pendingRemoteCandidates: []
    };
    activeCall = state;
    updateCallButtons();
    showCallPanel("Calling " + contact.name, "Requesting microphone and camera…", false);

    try {
        state.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: mode === "video" });
        if (activeCall !== state) {
            state.localStream.getTracks().forEach(function(track) { track.stop(); });
            return;
        }
        configurePeer(state);
        callPanelMessage("Calling…");
        const offer = await state.peer.createOffer();
        await state.peer.setLocalDescription(offer);
        const response = await fetch("/api/calls/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contactId: contact.id, mode: mode, offer: state.peer.localDescription.toJSON() })
        });
        const result = await response.json().catch(function() { return {}; });
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "The call could not be started");
        if (activeCall !== state) {
            postCallSignal(result.callId, "hangup").catch(function() {});
            return;
        }
        state.callId = result.callId;
        state.signalsReady = true;
        flushLocalCandidates(state);
        if (!state.answerReceived && !state.connected) playCallSound("outgoing.wav");
        callPanelMessage("Ringing " + contact.name + "…");
    } catch (error) {
        const message = error.name === "NotAllowedError" || error.name === "PermissionDeniedError"
            ? "Allow microphone and camera access to call."
            : error.message || "The call could not be started.";
        finishCall(state, message, null);
    }
}

async function acceptCall() {
    const state = activeCall;
    if (!state || state.role !== "callee" || state.accepting) return;
    stopCallSound();
    state.accepting = true;
    document.getElementById("incomingCallButtons").hidden = true;
    document.getElementById("activeCallButtons").hidden = false;
    showCallPanel("Call with " + state.peerName, "Requesting microphone and camera…", false);
    try {
        state.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: state.mode === "video" });
        if (activeCall !== state) {
            state.localStream.getTracks().forEach(function(track) { track.stop(); });
            return;
        }
        configurePeer(state);
        await state.peer.setRemoteDescription(new RTCSessionDescription(state.offer));
        const videoTransceiver = state.peer.getTransceivers().find(function(transceiver) {
            return transceiver.receiver.track.kind === "video";
        });
        if (videoTransceiver) state.videoSender = videoTransceiver.sender;
        updateScreenShareButton(state);
        flushRemoteCandidates(state);
        const answer = await state.peer.createAnswer();
        await state.peer.setLocalDescription(answer);
        await postCallSignal(state.callId, "answer", { answer: state.peer.localDescription.toJSON() });
        state.signalsReady = true;
        flushLocalCandidates(state);
        callPanelMessage("Connecting…");
    } catch (error) {
        finishCall(state, error.name === "NotAllowedError" || error.name === "PermissionDeniedError"
            ? "Allow microphone and camera access to answer."
            : "Could not answer the call: " + error.message, "decline");
    }
}

function startCallEvents() {
    if (!window.EventSource || callStream) return;
    callStream = new EventSource("/api/calls/stream");
    callStream.onmessage = async function(event) {
        let message;
        try { message = JSON.parse(event.data); }
        catch (error) { return; }

        if (message.type === "incoming") {
            if (activeCall) {
                if (activeCall.callId === message.callId) return;
                postCallSignal(message.callId, "busy").catch(function() {});
                return;
            }
            activeCall = {
                callId: message.callId,
                peerName: message.from || "Pingtalk user",
                mode: message.mode === "video" ? "video" : "audio",
                role: "callee",
                offer: message.offer,
                pendingLocalCandidates: [],
                pendingRemoteCandidates: []
            };
            updateCallButtons();
            showCallPanel((activeCall.mode === "video" ? "Video call from " : "Voice call from ") + activeCall.peerName,
                "Incoming call", true);
            playCallSound("incoming.wav");
            return;
        }

        const state = activeCall;
        if (!state || state.callId !== message.callId) return;
        if (message.type === "accepted") {
            if (state.role === "callee" && !state.accepting) finishCall(state, "Call answered in another tab.", null);
            return;
        }
        if (message.type === "ended") {
            finishCallFromEvent(state, message.reason);
            return;
        }
        if (message.type === "screen") {
            state.remoteSharing = message.sharing;
            updateCallVisuals(state);
            callPanelMessage(message.sharing ? state.peerName + " is sharing their screen." : (state.screenStream ? "You are sharing your screen." : "Connected"));
            return;
        }
        if (message.type === "ice" && message.candidate) {
            if (state.peer && state.peer.remoteDescription) {
                state.peer.addIceCandidate(new RTCIceCandidate(message.candidate)).catch(function() {});
            } else {
                state.pendingRemoteCandidates.push(message.candidate);
            }
            return;
        }
        if (message.type === "answer" && state.role === "caller" && state.peer) {
            state.answerReceived = true;
            stopCallSound();
            try {
                await state.peer.setRemoteDescription(new RTCSessionDescription(message.answer));
                flushRemoteCandidates(state);
                callPanelMessage("Connecting…");
            } catch (error) {
                finishCall(state, "Could not connect the call.", "hangup");
            }
        }
    };
}

async function declineCall() {
    const state = activeCall;
    if (!state) return;
    finishCall(state, "Call declined.", "decline");
}

function hangUpCall() {
    const state = activeCall;
    if (!state) return;
    const signalType = state.role === "callee" && !state.accepting ? "decline" : "hangup";
    finishCall(state, "Call ended.", signalType);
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

function beginMessageEdit(message, line) {
    if (!currentContact) return;
    const contactId = currentContact.id;
    const form = document.createElement("form");
    form.className = "edit-message-form";

    const input = document.createElement("textarea");
    input.value = message.text;
    input.maxLength = 2000;
    input.rows = 2;
    input.setAttribute("aria-label", "Edit message");
    input.required = true;

    const actions = document.createElement("div");
    actions.className = "message-actions";
    const saveButton = document.createElement("button");
    saveButton.type = "submit";
    saveButton.textContent = "Save";
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.textContent = "Cancel";
    cancelButton.onclick = function() {
        if (!currentContact || currentContact.id !== contactId) return;
        lastMessageSignature = "";
        loadMessages(false).catch(function() {});
    };
    actions.append(saveButton, cancelButton);
    form.append(input, actions);
    line.replaceChildren(form);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);

    input.addEventListener("keydown", function(event) {
        if (event.key === "Escape") {
            event.preventDefault();
            cancelButton.click();
        }
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            form.requestSubmit();
        }
    });

    form.onsubmit = async function(event) {
        event.preventDefault();
        if (!(await confirmSession())) return;
        const text = input.value.trim();
        if (!text || text.length > 2000) {
            setChatStatus("Messages must contain 1-2000 characters.");
            return;
        }

        saveButton.disabled = true;
        cancelButton.disabled = true;
        setChatStatus("Saving changes...");
        try {
            const response = await fetch("/api/messages", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ contactId: contactId, messageId: message.id, text: text })
            });
            const result = await response.json();
            if (response.status === 401) sessionExpired();
            if (!response.ok) throw new Error(result.error || "Message could not be updated");
            if (currentContact && currentContact.id === contactId) {
                lastMessageSignature = "";
                await loadMessages(false);
                setChatStatus("Message updated");
            }
        } catch (error) {
            setChatStatus("Could not edit: " + error.message);
            saveButton.disabled = false;
            cancelButton.disabled = false;
        }
    };
}

function stopLiveUpdates() {
    stopCurrentLiveUpdates();
    if (notificationStream) {
        notificationStream.close();
        notificationStream = null;
    }
    if (callStream) {
        callStream.close();
        callStream = null;
    }
    if (activeCall) {
        const state = activeCall;
        const signalType = state.role === "callee" && !state.accepting ? "decline" : "hangup";
        if (state.callId) {
            fetch("/api/calls/signal", {
                method: "POST",
                keepalive: true,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ callId: state.callId, type: signalType })
            }).catch(function() {});
        }
        finishCall(state, null, null);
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
            const result = JSON.parse(event.data);
            if (handleGroupRemoval(result)) return;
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
            if (handleGroupRemoval(result)) return;
            if (result.updatedGroupId) {
                refreshContacts().catch(function() {});
                return;
            }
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
    groupSidebarDismissed = false;
    updateGroupSidebar();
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

document.getElementById("closeGroupSidebar").onclick = function() {
    groupSidebarDismissed = true;
    groupSidebar.hidden = true;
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
        updateGroupSidebar();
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

document.getElementById("attachButton").onclick = function() {
    document.getElementById("attachmentInput").click();
};

document.getElementById("attachmentInput").onchange = async function(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    const contact = currentContact;
    if (!file || !contact) return;
    if (file.size > 10 * 1024 * 1024) {
        input.value = "";
        setChatStatus("Files must be 10 MB or smaller.");
        return;
    }
    if (!(await confirmSession())) {
        input.value = "";
        return;
    }

    const button = document.getElementById("attachButton");
    button.disabled = true;
    setChatStatus("Uploading " + file.name + "...");
    try {
        const response = await fetch("/api/messages/attachment", {
            method: "POST",
            headers: {
                "Content-Type": "application/octet-stream",
                "X-Pingtalk-Contact": encodeURIComponent(contact.id),
                "X-Pingtalk-Filename": encodeURIComponent(file.name)
            },
            body: file
        });
        const result = await response.json().catch(function() { return {}; });
        if (response.status === 401) sessionExpired();
        if (!response.ok) throw new Error(result.error || "File could not be uploaded");
        input.value = "";
        if (currentContact && currentContact.id === contact.id) {
            showMessages(result.messages || [], false);
            setChatStatus("File sent.");
        }
    } catch (error) {
        setChatStatus("Could not send file: " + error.message);
    } finally {
        input.value = "";
        updateMessageAvailability();
    }
};

document.getElementById("messageForm").onsubmit = async function(event) {
    event.preventDefault();
    if (!currentContact) return;
    if (!(await confirmSession())) return;

    const input = document.getElementById("message");
    const text = input.value.trim();
    if (!text || text.length > 2000) return;

    const button = document.getElementById("sendMessageButton");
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
        startCallEvents();
    })
    .catch(function() {
        window.location.replace("index.html");
    });

document.getElementById("logout").onclick = function() {
    stopLiveUpdates();
    fetch("/api/logout", { method: "POST" })
        .finally(function() { window.location.replace("index.html"); });
};

document.getElementById("audioCallButton").onclick = function() { beginCall("audio"); };
document.getElementById("videoCallButton").onclick = function() { beginCall("video"); };
document.getElementById("acceptCallButton").onclick = acceptCall;
document.getElementById("declineCallButton").onclick = declineCall;
document.getElementById("hangupCallButton").onclick = hangUpCall;
document.getElementById("muteCallButton").onclick = function() {
    if (!activeCall || !activeCall.localStream) return;
    const enabled = activeCall.localStream.getAudioTracks().some(function(track) { return track.enabled; });
    activeCall.localStream.getAudioTracks().forEach(function(track) { track.enabled = !enabled; });
    this.textContent = enabled ? "Unmute mic" : "Mute mic";
};
document.getElementById("cameraCallButton").onclick = function() {
    if (!activeCall || !activeCall.localStream) return;
    const enabled = activeCall.localStream.getVideoTracks().some(function(track) { return track.enabled; });
    activeCall.localStream.getVideoTracks().forEach(function(track) { track.enabled = !enabled; });
    this.textContent = enabled ? "Turn camera on" : "Turn camera off";
};
document.getElementById("screenShareButton").onclick = function() {
    if (!activeCall) return;
    if (activeCall.screenStream) stopScreenShare(activeCall);
    else startScreenShare();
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
