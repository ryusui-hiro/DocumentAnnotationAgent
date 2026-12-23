/** Packages wait here only until the review page has read them. Nothing is stored. */
const waiting = new Map<string, unknown>();

const review = async (tab: chrome.Tab, query: Record<string, string>) => { await chrome.tabs.create({ url: chrome.runtime.getURL(`review.html?${new URLSearchParams(query)}`), index: tab.index + 1 }); };

// Clicking the icon is the only way in, and it opens only the tab in front.
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] }).catch(() => review(tab, { problem: 'page' }));
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.kind === 'picked' && sender.tab) { const id = crypto.randomUUID(); waiting.clear(); waiting.set(id, message.value); void review(sender.tab, { id }); }
  if (message?.kind === 'problem' && sender.tab) void review(sender.tab, { problem: message.value === 'pdf' ? 'pdf' : 'page' });
  if (message?.kind === 'take' && sender.url?.startsWith(chrome.runtime.getURL('review.html'))) { reply(waiting.get(message.id) ?? null); waiting.delete(message.id); }
});
