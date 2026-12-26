import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { AppError } from "../core/errors";
import { consume, RULES } from "../core/rate-limit";
import type { Db } from "../db/index";

export interface ProviderEntry {
  name: string;
  model: LanguageModel;
}

export function getConfiguredProviders(): ProviderEntry[] {
  const entries: ProviderEntry[] = [];

  if (process.env.NVIDIA_API_KEY) {
    const nim = createOpenAICompatible({
      name: "nvidia-nim",
      baseURL: "https://integrate.api.nvidia.com/v1",
      apiKey: process.env.NVIDIA_API_KEY,
    });
    const modelId = process.env.LLM_MODEL?.trim() || "nvidia/nemotron-3.5-lightning-30b-a3b";
    entries.push({ name: `nim:${modelId}`, model: nim(modelId) });
  }

  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    const google = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY });
    const geminiId = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
    entries.push({ name: `gemini:${geminiId}`, model: google(geminiId) });
  }

  if (process.env.GROQ_API_KEY) {
    const groq = createGroq({ apiKey: process.env.GROQ_API_KEY });
    entries.push({ name: "groq:llama-3.3-70b-versatile", model: groq("llama-3.3-70b-versatile") });
  }

  return entries;
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { statusCode?: number; status?: number; message?: string };
  if (anyErr.statusCode === 429 || anyErr.status === 429) return true;
  if (typeof anyErr.message === "string" && /\b429\b|rate.?limit|quota/i.test(anyErr.message)) return true;
  return false;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs `fn` with one wrapped model. Every request to a provider (each agent step, retry
 * and fallback) is counted in rate_limits BEFORE it is made. Retries and fallback happen
 * inside a single step, so tools that already ran are never run again.
 * Callers must pass maxRetries: 0 so the SDK does not retry on its own.
 */
export async function callWithModelBudget<T>(
  db: Db,
  fn: (model: LanguageModel) => PromiseLike<T>,
  providers: ProviderEntry[] = getConfiguredProviders(),
): Promise<{ result: T; provider: string; modelCalls: number }> {
  if (providers.length === 0) {
    throw new AppError(
      "LLM_NOT_CONFIGURED",
      "No LLM provider key configured. Set NVIDIA_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY, or GROQ_API_KEY.",
      503,
    );
  }

  let modelCalls = 0;
  let current = 0; // stays on the fallback once we have switched

  async function call(method: "doGenerate" | "doStream", options: unknown) {
    let lastError: unknown;
    for (; current < providers.length; current++) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const budget = await consume(db, RULES.modelCall());
        if (!budget.ok) {
          throw new AppError(
            "MODEL_RATE_LIMITED",
            `Model call budget exceeded. Retry after ${budget.retryAfterSeconds} seconds.`,
            429,
            { retryAfterSeconds: budget.retryAfterSeconds },
            budget.retryAfterSeconds,
          );
        }
        modelCalls += 1;
        try {
          const model = providers[current]!.model as any;
          return await model[method](options);
        } catch (err) {
          lastError = err;
          if (!isRateLimitError(err) || attempt === 2) break;
          await sleep(500 * 2 ** attempt);
        }
      }
    }
    current = providers.length - 1;
    throw lastError instanceof Error ? lastError : new AppError("LLM_FAILED", "All LLM providers failed", 502);
  }

  const first = providers[0]!.model as any;
  const budgeted = {
    specificationVersion: first.specificationVersion,
    provider: "budgeted",
    modelId: first.modelId,
    supportedUrls: first.supportedUrls ?? {},
    doGenerate: (options: unknown) => call("doGenerate", options),
    doStream: (options: unknown) => call("doStream", options),
  } as unknown as LanguageModel;

  const result = await fn(budgeted);
  return { result, provider: providers[current]!.name, modelCalls };
}
