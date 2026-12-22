async function sendForm(url, form, message) {
    const data = Object.fromEntries(new FormData(form));
    const button = form.querySelector("button");
    message.textContent = "";
    button.disabled = true;

    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data)
        });
        const result = await response.json();

        if (!response.ok) {
            message.textContent = response.status === 404
                ? "This is the static Live Server. Start Pingtalk with npm start instead."
                : result.error || "Something went wrong.";
            return;
        }

        window.location.href = "main-contacts.html";
    } catch (error) {
        message.textContent = "The server is not running.";
    } finally {
        button.disabled = false;
    }
}

if (new URLSearchParams(window.location.search).get("expired") === "1") {
    document.getElementById("loginMessage").textContent = "Your session expired. Please log in again.";
}

document.getElementById("loginForm").onsubmit = function(event) {
    event.preventDefault();
    sendForm("/api/login", event.target, document.getElementById("loginMessage"));
};

document.getElementById("signupForm").onsubmit = function(event) {
    event.preventDefault();
    sendForm("/api/signup", event.target, document.getElementById("signupMessage"));
};
