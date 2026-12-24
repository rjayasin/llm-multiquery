// Core fan-out logic, shared by the omnibox keyword and the popup shortcut.
//
// Submitting only works in a focused tab (Firefox throttles background tabs, so
// the send button's pointer events don't take effect there). So we:
//   1. open all three tabs in the background (they prefill + load in parallel),
//   2. activate them one at a time, waiting for each to report it submitted
//      (or time out) before moving to the next.
// Each content script submits as soon as its tab becomes the focused one.
//
// Claude and ChatGPT prefill from the ?q= URL param; Gemini has no such param,
// so gemini-content.js types the query in.

const STORAGE_KEY = "pendingGeminiQuery";

const ACTIVATE_TIMEOUT_MS = 10000;

// Resolver for the tab currently being waited on; called when it reports done.
let doneResolve = null;
let waitingTabId = null;

function waitForDone(tabId, timeoutMs) {
  waitingTabId = tabId;
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      doneResolve = null;
      resolve();
    };
    doneResolve = finish;
    timer = setTimeout(finish, timeoutMs);
  });
}

async function launch(query) {
  const q = (query || "").trim();
  if (!q) return;

  const encoded = encodeURIComponent(q);

  await browser.storage.local.set({
    submitClaude: true,
    submitChatgpt: true,
    [STORAGE_KEY]: q
  });

  const urls = [
    `https://claude.ai/new?q=${encoded}`,
    `https://chatgpt.com/?q=${encoded}`,
    "https://gemini.google.com/app"
  ];

  // Open them all up front (background) so they load in parallel.
  const tabs = [];
  for (const url of urls) {
    tabs.push(await browser.tabs.create({ url, active: false }));
  }

  // Focus each in turn; each tab submits while it's the active one.
  for (const tab of tabs) {
    const done = waitForDone(tab.id, ACTIVATE_TIMEOUT_MS);
    await browser.tabs.update(tab.id, { active: true });
    await done;
  }
}

// Omnibox: typing `llm <query>` in the address bar and pressing Enter.
browser.omnibox.setDefaultSuggestion({
  description: "Ask Claude, ChatGPT, and Gemini all at once"
});
browser.omnibox.onInputEntered.addListener((text) => {
  launch(text);
});

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg) return;
  // Popup hands us the query typed into popup.html.
  if (msg.type === "launch") launch(msg.query);
  // The currently-focused content script finished — advance to the next tab.
  else if (msg.type === "autosubmit-done" && sender.tab?.id === waitingTabId && doneResolve) {
    doneResolve();
  }
});
