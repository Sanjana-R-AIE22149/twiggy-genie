import { z } from "zod";
import { AppError } from "../../../../core/errors";
import { RULES } from "../../../../core/rate-limit";
import { getDb } from "../../../../db/index";
import { enforceRateLimit, jsonOk, parseJson, requireAuth, withApiHandler } from "../../_lib/http";

export const maxDuration = 60;

const transcribeSchema = z.object({
  audioBase64: z.string().min(100).max(8_000_000),
  format: z.enum(["wav", "mp3"]).default("wav"),
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  await requireAuth(req, db);
  await enforceRateLimit(db, RULES.modelCall());

  const body = await parseJson(req, transcribeSchema);
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) {
    throw new AppError("LLM_NOT_CONFIGURED", "NVIDIA_API_KEY is required for server-side voice transcription", 503);
  }

  const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      max_tokens: 512,
      temperature: 0.1,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Transcribe the spoken English or Hinglish food-ordering request verbatim. Output ONLY the exact transcript text with no quotes or explanation. If the audio is silent or unintelligible, output EMPTY.",
            },
            {
              type: "input_audio",
              input_audio: { data: body.audioBase64, format: body.format },
            },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new AppError("TRANSCRIBE_FAILED", `Voice transcription failed (${res.status}): ${detail.slice(0, 200)}`, 502);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  const raw = data.choices?.[0]?.message?.content?.trim() ?? "";
  const text = raw === "EMPTY" ? "" : raw;
  return jsonOk({ text });
});
