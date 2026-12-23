/** The few extension calls used here, so no type package is needed. */
declare namespace chrome {
  type Tab = { id?: number; index: number; url?: string };
  namespace action { const onClicked: { addListener(listener: (tab: Tab) => void): void } }
  namespace scripting { function executeScript(details: { target: { tabId: number }; files: string[] }): Promise<unknown> }
  namespace tabs { function create(options: { url: string; index?: number }): Promise<Tab> }
  namespace runtime {
    const id: string;
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<unknown>;
    const onMessage: { addListener(listener: (message: any, sender: { id?: string; tab?: Tab; url?: string }, reply: (value: unknown) => void) => boolean | void): void };
  }
}
