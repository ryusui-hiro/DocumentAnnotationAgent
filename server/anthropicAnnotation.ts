import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import {
  createIntentZodSchema, intentAnnotationPrompt, IntentBlockStream, streamCallbacks,
  validateInput, type IntentAnnotationInput, type IntentAnnotationResult,
} from '../src/intentAnnotation';

export const opusModel = 'claude-opus-5-6';

export async function annotateWithOpus(args: IntentAnnotationInput, client?: Anthropic): Promise<IntentAnnotationResult> {
  validateInput(args);
  const scanner = new IntentBlockStream(args.pageNumber, streamCallbacks(args), args.labelRules);
  const schema = createIntentZodSchema(args.labelRules);
  try {
    const api = client ?? new Anthropic({ maxRetries: 0, timeout: 240000 });
    const stream = api.messages.stream({
      model: opusModel, max_tokens: 12000,
      output_config: { format: zodOutputFormat(schema) },
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: args.imageDataUrl.split(',')[1] } },
        { type: 'text', text: intentAnnotationPrompt(args.instruction, args.labelRules) },
      ] }],
    }, { signal: args.signal });
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') scanner.push(event.delta.text);
    }
    const message = await stream.finalMessage();
    if (message.stop_reason !== 'end_turn') throw new Error('Incomplete response');
    const result = scanner.finish(message.content.map(block => block.type === 'text' ? block.text : '').join(''));
    const usage = message.usage;
    const cachedInputTokens = usage.cache_read_input_tokens ?? 0;
    const inputTokens = usage.input_tokens + cachedInputTokens + (usage.cache_creation_input_tokens ?? 0);
    return {
      ...result, pageNumber: args.pageNumber, sourcePageNumber: args.sourcePageNumber ?? args.pageNumber,
      provider: 'anthropic', model: message.model, route: 'picture', generatedAt: new Date().toISOString(),
      usage: { inputTokens, cachedInputTokens, outputTokens: usage.output_tokens, reasoningTokens: 0, totalTokens: inputTokens + usage.output_tokens },
    };
  } catch (error) {
    args.signal?.throwIfAborted();
    if (error instanceof Anthropic.APIError && error.status) {
      throw new Error([401, 403].includes(error.status) ? 'Anthropic authentication failed. Check ant auth status.' : `Anthropic API error (HTTP ${error.status}).`);
    }
    throw new Error('Claude Opus 5.6 did not return valid annotations. Retry this page.');
  }
}
