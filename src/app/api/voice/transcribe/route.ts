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

async function transcribeWithGroq(audioBase64: string, format: "wav" | "mp3", apiKey: string): Promise<string> {
  const bytes = Buffer.from(audioBase64, "base64");
  const blob = new Blob([bytes], { type: format === "wav" ? "audio/wav" : "audio/mpeg" });
  const form = new FormData();
  form.append("file", blob, `speech.${format}`);
  form.append("model", "whisper-large-v3-turbo");
  form.append("language", "en");
  form.append(
    "prompt",
    "Indian food delivery order in English or Hinglish: biryani, dosa, paneer, masala, jain, veg, spicy, under 300, confirm, yes, haan.",
  );

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new AppError("TRANSCRIBE_FAILED", `Groq Whisper failed (${res.status}): ${detail.slice(0, 200)}`, 502);
  }
  const data = (await res.json()) as { text?: string };
  return data.text?.trim() ?? "";
}

async function transcribeWithNim(audioBase64: string, format: "wav" | "mp3", apiKey: string): Promise<string> {
  const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      max_tokens: 1024,
      temperature: 0,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: [
                "You are a strict speech-to-text transcriber for an Indian food delivery app (English and Hinglish).",
                "Transcribe ONLY the exact words clearly spoken in the audio.",
                "Do NOT invent, paraphrase, or guess words if the audio is unclear or silent.",
                "Output ONLY the transcript text (no quotes, no explanation), or EMPTY if no clear speech is heard.",
              ].join(" "),
            },
            {
              type: "input_audio",
              input_audio: { data: audioBase64, format },
            },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new AppError("TRANSCRIBE_FAILED", `NIM transcription failed (${res.status}): ${detail.slice(0, 200)}`, 502);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  const raw = data.choices?.[0]?.message?.content?.trim() ?? "";
  return raw === "EMPTY" ? "" : raw;
}

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  await requireAuth(req, db);
  await enforceRateLimit(db, RULES.modelCall());

  const body = await parseJson(req, transcribeSchema);
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const nimKey = process.env.NVIDIA_API_KEY?.trim();

  if (groqKey) {
    const text = await transcribeWithGroq(body.audioBase64, body.format, groqKey);
    return jsonOk({ text, provider: "groq:whisper-large-v3-turbo" });
  }

  if (nimKey) {
    const text = await transcribeWithNim(body.audioBase64, body.format, nimKey);
    return jsonOk({ text, provider: "nim:nemotron-3-nano-omni" });
  }

  throw new AppError("LLM_NOT_CONFIGURED", "No voice transcription key configured (GROQ_API_KEY or NVIDIA_API_KEY).", 503);
});
