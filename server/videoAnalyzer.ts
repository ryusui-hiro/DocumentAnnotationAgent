import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppServerClient, readFinalAgentMessage } from './codexAppServer';
import { zeroTokenUsage, type VideoModelAdapter } from '../src/videoAnalysis';
import type { TokenUsage } from '../src/types';

export * from '../src/videoAnalysis';

type CodexMessage = { method?: string; params?: Record<string, unknown> };
export type VideoAppServerClient = {
  initialize(): Promise<void>;
  request<T>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  onNotification(handler: (message: CodexMessage) => void): () => void;
  onceNotification<T>(method: string, predicate: (params: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<T>;
  close(): void;
};

const extension = (dataUrl: string) => dataUrl.startsWith('data:image/png') ? 'png' : dataUrl.startsWith('data:image/webp') ? 'webp' : 'jpg';

/**
 * Codex App Server accepts local images but no video items, so this adapter
 * sends the sampled frames (each preceded by its timestamp) and the summary.
 */
export function createCodexVideoAdapter(createClient: () => VideoAppServerClient = () => new AppServerClient()): VideoModelAdapter {
  return {
    provider: 'codex-app-server',
    async analyze(request) {
      if (process.env.CODEX_APP_SERVER_DISABLED === 'true') throw new Error('Codex App Server is disabled.');
      request.signal?.throwIfAborted();
      const directory = await mkdtemp(join(tmpdir(), 'annotation-video-'));
      const client = createClient();
      const abort = () => client.close();
      request.signal?.addEventListener('abort', abort, { once: true });
      let usage: TokenUsage = zeroTokenUsage();
      try {
        const input: Array<Record<string, unknown>> = [{ type: 'text', text: `${request.instructions}\n\nMotion summary (JSON):\n${request.summaryText}`, text_elements: [] }];
        for (const [index, frame] of request.frames.entries()) {
          const path = join(directory, `frame-${String(index).padStart(3, '0')}.${extension(frame.imageDataUrl)}`);
          await writeFile(path, Buffer.from(frame.imageDataUrl.split(',')[1]!, 'base64'));
          input.push({ type: 'text', text: `Frame at t=${frame.t.toFixed(2)} s`, text_elements: [] }, { type: 'localImage', path, detail: request.frames.length <= 3 ? 'high' : 'low' });
        }
        await client.initialize();
        const started = await client.request<{ thread: { id: string } }>('thread/start', { model: request.model, sandbox: 'read-only', approvalPolicy: 'never', cwd: directory, ephemeral: true });
        const threadId = started.thread?.id;
        if (!threadId) throw new Error('Codex did not return a video analysis thread ID.');
        client.onNotification((message) => {
          if (message.method !== 'thread/tokenUsage/updated' || message.params?.threadId !== threadId) return;
          const last = (message.params.tokenUsage as { last?: Record<string, number> } | undefined)?.last;
          if (last) usage = { inputTokens: last.inputTokens ?? 0, outputTokens: last.outputTokens ?? 0, reasoningTokens: last.reasoningOutputTokens ?? 0, cachedInputTokens: last.cachedInputTokens ?? 0, totalTokens: last.totalTokens ?? 0 };
        });
        const completed = client.onceNotification<{ turn: { id?: string; status?: string; items?: Array<{ type: string; text?: string }> } }>('turn/completed', (params) => params.threadId === threadId, 300000);
        // A failed start or cancellation can also reject the pending completion.
        void completed.catch(() => undefined);
        await client.request('turn/start', { threadId, model: request.model, effort: request.reasoningEffort || 'medium', outputSchema: request.outputSchema, input });
        const outputText = await readFinalAgentMessage(client, threadId, await completed);
        request.signal?.throwIfAborted();
        return { outputText, usage, videoInput: 'frames', warnings: [] };
      } finally {
        request.signal?.removeEventListener('abort', abort);
        client.close();
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
