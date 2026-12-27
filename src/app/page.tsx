"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  LogOut,
  Mic,
  MicOff,
  Package,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  User,
  Volume2,
  VolumeX,
  Wrench,
} from "lucide-react";

type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

interface Profile {
  userId: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  city: string;
  address: string;
}

interface CartItem {
  dishId: string;
  name: string;
  vegType: string;
  price: number;
  quantity: number;
  lineTotal: number;
}

interface Cart {
  restaurantId: string | null;
  restaurantName: string | null;
  items: CartItem[];
  subtotal: number;
  total: number;
  etaMinutes: number | null;
  version: number;
}

interface Preview {
  confirmationId: string;
  restaurantName: string;
  address: string;
  total: number;
  etaMinutes: number;
  requiresHighValueAck: boolean;
  overBudget: boolean;
  budget: number | null;
  expiresAt: string;
}

interface Order {
  id: string;
  restaurantName: string;
  total: number;
  etaMinutes: number;
  status: string;
  placedAt: string;
  items: { dishId: string; name: string; price: number; quantity: number }[];
}

interface UsualItem {
  dishId: string;
  name: string;
  restaurantName: string;
  price: number;
  orderCount: number;
}

interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
}

interface ChatItem {
  role: "user" | "assistant";
  text: string;
  provider?: string;
  toolTrace?: ToolTrace[];
}

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const QUICK_PROMPTS = [
  "Order something spicy under 300 in 30 mins",
  "Bhai, kuch veg aur spicy mangwa do 300 ke andar",
  "Suggest something good for right now",
  "Show me my usual orders",
];

function renderInline(text: string) {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code key={i} style={{ background: "#0d1017", padding: "1px 5px", borderRadius: 4, fontSize: "0.9em", border: "1px solid var(--border)" }}>
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{tok}</span>;
  });
}

function renderFormattedText(text: string) {
  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim().startsWith("|") && i + 1 < lines.length && /^\|[\s:|-]+\|/.test(lines[i + 1]!.trim())) {
      const parseRow = (row: string) =>
        row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith("|")) {
        rows.push(parseRow(lines[i]!));
        i += 1;
      }
      blocks.push(
        <table key={`tbl-${i}`} className="twiggy-md-table">
          <thead>
            <tr>
              {headers.map((h, hi) => (
                <th key={hi}>{renderInline(h)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>
                {headers.map((_, ci) => (
                  <td key={ci}>{renderInline(r[ci] ?? "")}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }

    if (/^#{1,3}\s+/.test(line)) {
      const content = line.replace(/^#{1,3}\s+/, "");
      blocks.push(
        <div key={`h-${i}`} style={{ fontWeight: 700, marginTop: 6, marginBottom: 2 }}>
          {renderInline(content)}
        </div>,
      );
    } else if (/^\s*[-*]\s+/.test(line)) {
      const content = line.replace(/^\s*[-*]\s+/, "");
      blocks.push(
        <div key={`li-${i}`} style={{ paddingLeft: 12, display: "flex", gap: 6 }}>
          <span style={{ color: "var(--accent)" }}>•</span>
          <span>{renderInline(content)}</span>
        </div>,
      );
    } else if (!line.trim()) {
      blocks.push(<div key={`sp-${i}`} style={{ height: 6 }} />);
    } else {
      blocks.push(<div key={`p-${i}`}>{renderInline(line)}</div>);
    }
    i += 1;
  }

  return blocks;
}

/**
 * Downsamples Float32 PCM chunks to 16kHz mono 16-bit WAV using box-filter averaging
 * and peak normalization, returning null if audio is near-silent (prevents ASR hallucinations).
 */
function encodeWavBase64(chunks: Float32Array[], inputSampleRate: number): string | null {
  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  if (totalLen === 0) return null;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  let sumSq = 0;
  let peak = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    for (let i = 0; i < c.length; i++) {
      const s = c[i]!;
      sumSq += s * s;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;
    }
    offset += c.length;
  }

  const rms = Math.sqrt(sumSq / totalLen);
  if (rms < 0.004 || peak < 0.015) return null;

  const gain = Math.min(8, 0.88 / peak);
  const targetRate = 16000;
  const ratio = inputSampleRate / targetRate;
  const outLen = Math.max(1, Math.floor(merged.length / ratio));
  const buffer = new ArrayBuffer(44 + outLen * 2);
  const view = new DataView(buffer);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + outLen * 2, true);
  writeStr(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, outLen * 2, true);

  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(merged.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let acc = 0;
    for (let j = start; j < end; j++) acc += merged[j]!;
    const avg = (acc / (end - start)) * gain;
    const clamped = Math.max(-1, Math.min(1, avg));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

export default function Home() {
  const [token, setToken] = useState<string>("");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);
  const [usuals, setUsuals] = useState<UsualItem[]>([]);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [voiceEngine, setVoiceEngine] = useState<"browser" | "server">("browser");
  const [voiceState, setVoiceState] = useState<"idle" | "recording" | "transcribing">("idle");
  const [lastTranscript, setLastTranscript] = useState("");
  const [editingProfile, setEditingProfile] = useState(false);
  const [editDiet, setEditDiet] = useState<Diet>("veg");
  const [editAllergens, setEditAllergens] = useState("");
  const [editCity, setEditCity] = useState("Bengaluru");
  const [editAddress, setEditAddress] = useState("");
  const [editBudget, setEditBudget] = useState("");
  const [error, setError] = useState<string | null>(null);
  const orderStatusMapRef = useRef<Record<string, string>>({});
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const recorderRef = useRef<{ stop: () => Promise<string | null> } | null>(null);
  const browserRecRef = useRef<{ stop: () => void } | null>(null);

  // Auth form state
  const [authMode, setAuthMode] = useState<"demo" | "login" | "signup">("demo");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergensText, setAllergensText] = useState("peanut");
  const [city, setCity] = useState("Bengaluru");
  const [address, setAddress] = useState("100 MG Road, Bengaluru");
  const [budget, setBudget] = useState("400");

  const api = useCallback(
    async <T,>(path: string, init?: RequestInit, authToken = token): Promise<T> => {
      const res = await fetch(path, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(init?.headers ?? {}),
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message || `Request failed (${res.status})`);
      }
      return data as T;
    },
    [token],
  );

  const refreshAll = useCallback(
    async (authToken = token) => {
      if (!authToken) return;
      const [me, cartData, ordersData, usualData, chatData] = await Promise.all([
        api<{ profile: Profile }>("/api/auth/me", undefined, authToken),
        api<Cart>("/api/cart", undefined, authToken),
        api<{ orders: Order[] }>("/api/orders?limit=10", undefined, authToken),
        api<{ usual: UsualItem[] }>("/api/orders/usual", undefined, authToken),
        api<{ messages: { role: string; content: { text?: string; provider?: string; toolTrace?: ToolTrace[] } }[] }>(
          "/api/chat",
          undefined,
          authToken,
        ),
      ]);
      setProfile(me.profile);
      setCart(cartData);
      setOrders(ordersData.orders);
      for (const o of ordersData.orders) {
        orderStatusMapRef.current[o.id] = o.status;
      }
      setUsuals(usualData.usual);
      setMessages(
        chatData.messages.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          text: m.content?.text ?? "",
          provider: m.content?.provider,
          toolTrace: m.content?.toolTrace,
        })),
      );
    },
    [api, token],
  );

  useEffect(() => {
    const saved = window.localStorage.getItem("twiggy_token");
    if (saved) {
      setToken(saved);
      refreshAll(saved).catch(() => {
        window.localStorage.removeItem("twiggy_token");
        setToken("");
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const allergens = allergensText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      let data: { token: string; profile: Profile };
      if (authMode === "demo") {
        data = await api("/api/eval/token", {
          method: "POST",
          body: JSON.stringify({
            diet,
            allergens,
            city,
            budget: budget ? Number(budget) : null,
          }),
        });
      } else if (authMode === "signup") {
        data = await api("/api/auth/signup", {
          method: "POST",
          body: JSON.stringify({
            email,
            password,
            diet,
            allergens,
            city,
            address,
            budget: budget ? Number(budget) : null,
          }),
        });
      } else {
        data = await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password }),
        });
      }
      window.localStorage.setItem("twiggy_token", data.token);
      setToken(data.token);
      await refreshAll(data.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    }
  };

  const logout = () => {
    window.localStorage.removeItem("twiggy_token");
    setToken("");
    setProfile(null);
    setCart(null);
    setPreview(null);
    setMessages([]);
    setOrders([]);
    setUsuals([]);
    setPassword("");
    setError(null);
    setAuthMode("demo");
  };

  useEffect(() => {
    if (!token) return;
    const hasActive = orders.some((o) => o.status !== "delivered" && o.status !== "cancelled");
    if (!hasActive) return;

    const timer = window.setInterval(async () => {
      try {
        const data = await api<{ orders: Order[] }>("/api/orders?limit=10", undefined, token);
        const transitions: string[] = [];
        for (const o of data.orders) {
          const prevStatus = orderStatusMapRef.current[o.id];
          if (prevStatus && prevStatus !== o.status) {
            transitions.push(`Order from **${o.restaurantName}** is now **${o.status.replaceAll("_", " ")}** (ETA ${o.etaMinutes} min).`);
          }
          orderStatusMapRef.current[o.id] = o.status;
        }
        setOrders(data.orders);
        if (transitions.length > 0) {
          setMessages((prev) => [
            ...prev,
            { role: "assistant", text: `Live Order Update: ${transitions.join(" ")}` },
          ]);
        }
      } catch {
        // ignore transient poll errors
      }
    }, 15_000);

    return () => window.clearInterval(timer);
  }, [api, orders, token]);

  const speakText = (text: string) => {
    if ((!ttsEnabled && !voiceMode) || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/[*_`#|]/g, " ").replace(/\s+/g, " ").trim();
    if (!clean) return;
    const utter = new SpeechSynthesisUtterance(clean.slice(0, 500));
    utter.lang = "en-IN";
    window.speechSynthesis.speak(utter);
  };

  const sendMessage = async (textOverride?: string) => {
    const msg = (textOverride ?? input).trim();
    if (!msg || sending) return;
    setError(null);
    setSending(true);
    setInput("");
    setMessages((prev) => [
      ...prev,
      { role: "user", text: msg },
      { role: "assistant", text: "", toolTrace: [] },
    ]);

    try {
      const res = await fetch("/api/chat?stream=1", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: msg }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `Chat failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalReply = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";

        for (const chunk of chunks) {
          const lines = chunk.split("\n");
          const eventLine = lines.find((l) => l.startsWith("event:"));
          const dataLine = lines.find((l) => l.startsWith("data:"));
          if (!eventLine || !dataLine) continue;
          const eventName = eventLine.slice(6).trim();
          const payload = JSON.parse(dataLine.slice(5).trim());

          if (eventName === "text") {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last?.role === "assistant") {
                next[next.length - 1] = { ...last, text: last.text + payload.text };
              }
              return next;
            });
          } else if (eventName === "tool") {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last?.role === "assistant") {
                next[next.length - 1] = { ...last, toolTrace: [...(last.toolTrace ?? []), payload.tool] };
              }
              return next;
            });
          } else if (eventName === "done") {
            finalReply = payload.reply;
            setMessages((prev) => {
              const next = [...prev];
              next[next.length - 1] = {
                role: "assistant",
                text: payload.reply,
                provider: payload.provider,
                toolTrace: payload.toolTrace,
              };
              return next;
            });
          } else if (eventName === "error") {
            throw new Error(payload?.error?.message || "Chat failed");
          }
        }
      }

      if (finalReply) speakText(finalReply);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Chat failed");
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        return last?.role === "assistant" && !last.text ? prev.slice(0, -1) : prev;
      });
    } finally {
      setSending(false);
    }
  };

  const startServerRecording = async (autoSend: boolean) => {
    if (listening && recorderRef.current) {
      setListening(false);
      setVoiceState("transcribing");
      try {
        const audioBase64 = await recorderRef.current.stop();
        recorderRef.current = null;
        if (!audioBase64) {
          setVoiceState("idle");
          setError("No clear speech detected — speak closer to your microphone.");
          return;
        }
        const res = await api<{ text: string }>("/api/voice/transcribe", {
          method: "POST",
          body: JSON.stringify({ audioBase64, format: "wav" }),
        });
        setVoiceState("idle");
        const transcript = res.text.trim();
        if (!transcript) {
          setError("Didn't catch clear words. Please try again.");
          return;
        }
        setLastTranscript(transcript);
        if (autoSend || voiceMode) {
          await sendMessage(transcript);
        } else {
          setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      } catch (err) {
        setVoiceState("idle");
        setError(err instanceof Error ? err.message : "Voice transcription failed.");
      }
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Microphone access is not available in this browser context.");
      return;
    }

    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const chunks: Float32Array[] = [];

      processor.onaudioprocess = (e) => {
        chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };

      source.connect(processor);
      processor.connect(ctx.destination);

      recorderRef.current = {
        stop: async () => {
          processor.disconnect();
          source.disconnect();
          stream.getTracks().forEach((t) => t.stop());
          const rate = ctx.sampleRate;
          await ctx.close().catch(() => {});
          return encodeWavBase64(chunks, rate);
        },
      };

      setListening(true);
      setVoiceState("recording");
    } catch (err) {
      setListening(false);
      setVoiceState("idle");
      setError(err instanceof Error ? `Microphone error: ${err.message}` : "Could not access microphone.");
    }
  };

  const toggleVoice = async (autoSend = false) => {
    if (listening && browserRecRef.current) {
      browserRecRef.current.stop();
      setListening(false);
      setVoiceState("idle");
      return;
    }
    if (listening && recorderRef.current) {
      await startServerRecording(autoSend);
      return;
    }

    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (voiceEngine === "browser" && SpeechRec) {
      setError(null);
      const rec = new SpeechRec() as {
        lang: string;
        interimResults: boolean;
        maxAlternatives: number;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: (e: { error?: string }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
      rec.lang = "en-IN";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      browserRecRef.current = rec;
      setListening(true);
      setVoiceState("recording");

      rec.onresult = async (event) => {
        const transcript = (event.results[0]?.[0]?.transcript ?? "").trim();
        if (transcript) {
          setLastTranscript(transcript);
          if (autoSend || voiceMode) {
            await sendMessage(transcript);
          } else {
            setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
          }
        }
      };
      rec.onerror = async (event) => {
        setListening(false);
        setVoiceState("idle");
        browserRecRef.current = null;
        if (event?.error === "network" || event?.error === "service-not-allowed") {
          setVoiceEngine("server");
          await startServerRecording(autoSend);
        } else if (event?.error === "not-allowed") {
          setError("Microphone permission denied. Please allow mic access in your browser site settings.");
        } else if (event?.error === "no-speech") {
          setError("No speech detected. Please speak clearly after clicking the mic.");
        } else {
          setError(`Browser speech failed (${event?.error || "error"}). Switched to Server AI Speech — tap mic again.`);
          setVoiceEngine("server");
        }
      };
      rec.onend = () => {
        setListening(false);
        setVoiceState("idle");
        browserRecRef.current = null;
      };

      try {
        rec.start();
        return;
      } catch {
        browserRecRef.current = null;
        setVoiceEngine("server");
      }
    }

    await startServerRecording(autoSend);
  };

  const handlePreview = async () => {
    setError(null);
    try {
      const p = await api<Preview>("/api/orders/preview", { method: "POST", body: JSON.stringify({}) });
      setPreview(p);
      setHighValueAck(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview failed");
    }
  };

  const handlePlaceOrder = async () => {
    if (!preview) return;
    setError(null);
    try {
      await api("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          confirmationId: preview.confirmationId,
          highValueAck: preview.requiresHighValueAck && highValueAck,
          overBudgetAck: preview.overBudget && highValueAck,
        }),
      });
      setPreview(null);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Order failed");
    }
  };

  const updateQty = async (dishId: string, quantity: number) => {
    if (cartBusy) return;
    setError(null);
    setCartBusy(true);
    try {
      const next = await api<Cart>(`/api/cart/items/${dishId}`, {
        method: "PATCH",
        body: JSON.stringify({ quantity }),
      });
      setCart(next);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cart update failed");
    } finally {
      setCartBusy(false);
    }
  };

  const quickAddUsual = async (dishId: string) => {
    if (cartBusy) return;
    setError(null);
    setCartBusy(true);
    try {
      const next = await api<Cart>("/api/cart/items", {
        method: "POST",
        body: JSON.stringify({ dishId, quantity: 1 }),
      });
      setCart(next);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add usual item");
    } finally {
      setCartBusy(false);
    }
  };

  const clearCartNow = async () => {
    if (cartBusy) return;
    setError(null);
    setCartBusy(true);
    try {
      const next = await api<Cart>("/api/cart", { method: "DELETE" });
      setCart(next);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear cart");
    } finally {
      setCartBusy(false);
    }
  };

  const cancelOrderById = async (orderId: string) => {
    setError(null);
    try {
      await api(`/api/orders/${orderId}/cancel`, { method: "POST" });
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel order");
    }
  };

  const openProfileEditor = () => {
    if (!profile) return;
    setEditDiet(profile.diet);
    setEditAllergens(profile.allergens.join(", "));
    setEditCity(profile.city);
    setEditAddress(profile.address);
    setEditBudget(profile.budget !== null ? String(profile.budget) : "");
    setEditingProfile(true);
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const updated = await api<Profile>("/api/profile", {
        method: "PATCH",
        body: JSON.stringify({
          diet: editDiet,
          allergens: editAllergens.split(",").map((s) => s.trim()).filter(Boolean),
          city: editCity,
          address: editAddress.trim(),
          budget: editBudget.trim() ? Number(editBudget) : null,
        }),
      });
      setProfile(updated);
      setPreview(null);
      setEditingProfile(false);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Profile update failed");
    }
  };

  if (!token || !profile) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div
          style={{
            width: "100%",
            maxWidth: 460,
            background: "var(--panel)",
            border: "1px solid var(--border)",
            borderRadius: 16,
            padding: 28,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: "linear-gradient(135deg, #f97316, #ea580c)", display: "grid", placeItems: "center" }}>
              <Sparkles size={20} color="#fff" />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: 22, lineHeight: 1.2 }}>Twiggy Genie</h1>
              <span style={{ fontSize: 12, color: "var(--muted)" }}>AI Food Ordering · MCP + Guardrails</span>
            </div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "12px 0 18px" }}>
            <span style={pillStyle}>Diet & Allergen Safe</span>
            <span style={pillStyle}>MCP /mcp</span>
            <span style={pillStyle}>English & Hinglish</span>
            <span style={pillStyle}>Voice Ready</span>
          </div>

          <div style={{ display: "flex", gap: 8, marginBottom: 18 }}>
            {(["demo", "login", "signup"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setAuthMode(m)}
                style={{
                  flex: 1,
                  padding: "8px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: authMode === m ? "var(--accent)" : "var(--panel-2)",
                  color: "var(--text)",
                  cursor: "pointer",
                  fontWeight: 600,
                }}
              >
                {m === "demo" ? "Quick Demo" : m === "login" ? "Login" : "Sign Up"}
              </button>
            ))}
          </div>

          {error && (
            <div style={{ background: "#450a0a", border: "1px solid #ef4444", padding: 10, borderRadius: 8, marginBottom: 14, fontSize: 13 }}>
              {error}
            </div>
          )}

          <form onSubmit={handleAuth} style={{ display: "grid", gap: 12 }}>
            {authMode !== "demo" && (
              <>
                <input
                  type="email"
                  required
                  placeholder="Email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  style={inputStyle}
                />
                <input
                  type="password"
                  required
                  placeholder="Password (min 6 chars)"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  style={inputStyle}
                />
              </>
            )}

            {authMode !== "login" && (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)} style={inputStyle}>
                    <option value="veg">Veg</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-Veg</option>
                  </select>
                  <select value={city} onChange={(e) => setCity(e.target.value)} style={inputStyle}>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <label style={labelStyle}>
                  <span>Allergens (comma-separated)</span>
                  <input
                    placeholder="e.g. peanut, dairy"
                    value={allergensText}
                    onChange={(e) => setAllergensText(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                <label style={labelStyle}>
                  <span>Budget in Rs (optional)</span>
                  <input
                    placeholder="e.g. 400"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                {authMode === "signup" && (
                  <label style={labelStyle}>
                    <span>Delivery address</span>
                    <input
                      required
                      placeholder="e.g. 100 MG Road, Bengaluru"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      style={inputStyle}
                    />
                  </label>
                )}
              </>
            )}

            <button type="submit" style={primaryBtn}>
              {authMode === "demo" ? "Start Demo Session" : authMode === "login" ? "Sign In" : "Create Account"}
            </button>
          </form>
        </div>
      </main>
    );
  }

  return (
    <div style={{ minHeight: "100vh", display: "grid", gridTemplateRows: "auto 1fr" }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "12px 20px",
          borderBottom: "1px solid var(--border)",
          background: "var(--panel)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Sparkles size={20} color="#f97316" />
          <strong>Twiggy Genie</strong>
          <span style={pillStyle}>
            <ShieldCheck size={13} /> {profile.diet.toUpperCase()}
          </span>
          {profile.allergens.length > 0 && <span style={pillStyle}>No: {profile.allergens.join(", ")}</span>}
          <span style={pillStyle}>{profile.city}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 13, color: "var(--muted)" }}>
            <User size={14} style={{ verticalAlign: "middle", marginRight: 4 }} />
            {profile.address}
          </span>
          <button
            onClick={() => {
              setTtsEnabled(true);
              setVoiceMode(true);
            }}
            style={{
              ...primaryBtn,
              padding: "6px 12px",
              fontSize: 13,
            }}
            title="Open Hands-Free Voice Ordering Mode"
          >
            <Mic size={14} /> Voice Mode
          </button>
          <button onClick={openProfileEditor} style={ghostBtn} title="Edit Profile" aria-label="Edit Profile">
            <Settings size={15} />
          </button>
          <button onClick={() => refreshAll()} style={ghostBtn} title="Refresh">
            <RefreshCw size={15} />
          </button>
          <button onClick={logout} style={ghostBtn} title="Logout">
            <LogOut size={15} />
          </button>
        </div>
      </header>

      {error && (
        <div style={{ background: "#450a0a", borderBottom: "1px solid #ef4444", padding: "8px 20px", fontSize: 13 }}>
          {error}
        </div>
      )}

      {voiceMode && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.72)",
            display: "grid",
            placeItems: "center",
            padding: 16,
            zIndex: 60,
          }}
        >
          <div
            style={{
              ...panelStyle,
              width: "100%",
              maxWidth: 440,
              display: "grid",
              gap: 14,
              textAlign: "center",
              boxShadow: "0 24px 60px rgba(0, 0, 0, 0.6)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Mic size={16} color="#f97316" /> Voice Ordering Mode
              </strong>
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== "undefined" && "speechSynthesis" in window) {
                    window.speechSynthesis.cancel();
                  }
                  setVoiceMode(false);
                }}
                style={chipBtn}
              >
                Close
              </button>
            </div>

            <div style={{ display: "flex", justifyContent: "center", gap: 6 }}>
              <button
                type="button"
                onClick={() => setVoiceEngine("browser")}
                style={{
                  ...chipBtn,
                  background: voiceEngine === "browser" ? "var(--accent)" : "var(--panel-2)",
                  borderColor: voiceEngine === "browser" ? "var(--accent)" : "var(--border)",
                }}
              >
                Browser Speech (Chrome/Edge)
              </button>
              <button
                type="button"
                onClick={() => setVoiceEngine("server")}
                style={{
                  ...chipBtn,
                  background: voiceEngine === "server" ? "var(--accent)" : "var(--panel-2)",
                  borderColor: voiceEngine === "server" ? "var(--accent)" : "var(--border)",
                }}
              >
                Server AI Speech (All Browsers)
              </button>
            </div>

            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              Tap the mic, speak in English or Hinglish, then tap again to send.
            </p>

            <div style={{ display: "grid", placeItems: "center", padding: "6px 0" }}>
              <button
                type="button"
                disabled={voiceState === "transcribing" || sending}
                onClick={() => toggleVoice(true)}
                style={{
                  width: 92,
                  height: 92,
                  borderRadius: "999px",
                  border: "2px solid rgba(255,255,255,0.18)",
                  background:
                    voiceState === "recording"
                      ? "#ef4444"
                      : voiceState === "transcribing" || sending
                        ? "var(--panel-2)"
                        : "linear-gradient(135deg, #f97316, #ea580c)",
                  color: "#fff",
                  cursor: "pointer",
                  display: "grid",
                  placeItems: "center",
                  boxShadow: voiceState === "recording" ? "0 0 0 10px rgba(239,68,68,0.22)" : "0 10px 30px rgba(249,115,22,0.3)",
                }}
                aria-label={voiceState === "recording" ? "Stop and send voice" : "Start speaking"}
              >
                {voiceState === "recording" ? <MicOff size={34} /> : <Mic size={34} />}
              </button>
            </div>

            <div style={{ fontSize: 14, fontWeight: 600 }}>
              {voiceState === "recording"
                ? "Listening... Tap mic to send"
                : voiceState === "transcribing"
                  ? "Transcribing speech..."
                  : sending
                    ? "Genie is preparing your reply..."
                    : "Tap mic to speak"}
            </div>

            {lastTranscript && (
              <div style={{ background: "var(--panel-2)", border: "1px solid var(--border)", borderRadius: 10, padding: 10, fontSize: 13, textAlign: "left" }}>
                <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>Last heard:</div>
                <div>{lastTranscript}</div>
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "center", gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== "undefined" && "speechSynthesis" in window) {
                    window.speechSynthesis.cancel();
                  }
                }}
                style={chipBtn}
              >
                Stop Speaking
              </button>
              <button type="button" onClick={() => sendMessage("yes")} disabled={sending} style={chipBtn}>
                Quick &ldquo;Yes&rdquo;
              </button>
            </div>
          </div>
        </div>
      )}

      {editingProfile && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "grid",
            placeItems: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <form
            onSubmit={saveProfile}
            style={{
              ...panelStyle,
              width: "100%",
              maxWidth: 420,
              display: "grid",
              gap: 12,
              boxShadow: "0 20px 50px rgba(0, 0, 0, 0.5)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>Edit Profile & Guardrails</strong>
              <button type="button" onClick={() => setEditingProfile(false)} style={chipBtn}>
                Close
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <label style={labelStyle}>
                <span>Diet</span>
                <select value={editDiet} onChange={(e) => setEditDiet(e.target.value as Diet)} style={inputStyle}>
                  <option value="veg">Veg</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-Veg</option>
                </select>
              </label>
              <label style={labelStyle}>
                <span>City</span>
                <select value={editCity} onChange={(e) => setEditCity(e.target.value)} style={inputStyle}>
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label style={labelStyle}>
              <span>Allergens (comma-separated)</span>
              <input value={editAllergens} onChange={(e) => setEditAllergens(e.target.value)} style={inputStyle} />
            </label>
            <label style={labelStyle}>
              <span>Budget in Rs (optional)</span>
              <input value={editBudget} onChange={(e) => setEditBudget(e.target.value)} style={inputStyle} />
            </label>
            <label style={labelStyle}>
              <span>Delivery address</span>
              <input required value={editAddress} onChange={(e) => setEditAddress(e.target.value)} style={inputStyle} />
            </label>
            <button type="submit" style={primaryBtn}>
              Save Profile
            </button>
          </form>
        </div>
      )}

      <div className="twiggy-grid">
        {/* Left: Genie Chat + Tool Trace */}
        <section className="twiggy-chat-panel" style={{ ...panelStyle, minWidth: 0, display: "grid", gridTemplateRows: "auto 1fr auto" }}>
          <div style={{ paddingBottom: 10, borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <strong style={{ whiteSpace: "nowrap" }}>Genie Assistant (English / Hinglish)</strong>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {QUICK_PROMPTS.map((q) => (
                <button key={q} onClick={() => sendMessage(q)} style={chipBtn}>
                  {q}
                </button>
              ))}
            </div>
          </div>

          <div style={{ overflowY: "auto", overflowX: "hidden", minWidth: 0, padding: "14px 4px", display: "flex", flexDirection: "column", gap: 12 }}>
            {messages.length === 0 && (
              <div style={{ color: "var(--muted)", fontSize: 14, textAlign: "center", marginTop: 40 }}>
                Ask Genie to find dishes, check menus, or build a cart. Orders always require your explicit confirmation!
              </div>
            )}
            {messages.map((m, idx) => (
              <div
                key={idx}
                style={{
                  alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                  maxWidth: "85%",
                  minWidth: 0,
                  overflowWrap: "anywhere",
                  background: m.role === "user" ? "#2a1d15" : "var(--panel-2)",
                  border: `1px solid ${m.role === "user" ? "#7c2d12" : "var(--border)"}`,
                  borderRadius: 12,
                  padding: "10px 14px",
                }}
              >
                <div style={{ fontSize: 14 }}>
                  {m.role === "assistant" ? renderFormattedText(m.text) : m.text}
                </div>
                {m.toolTrace && m.toolTrace.length > 0 && (
                  <details style={{ marginTop: 8, fontSize: 12, color: "var(--muted)" }}>
                    <summary style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}>
                      <Wrench size={12} /> Tool trace ({m.toolTrace.length} calls · {m.provider})
                    </summary>
                    <div style={{ marginTop: 6, display: "grid", gap: 6 }}>
                      {m.toolTrace.map((t, ti) => (
                        <div key={ti} style={{ background: "#111318", padding: 8, borderRadius: 6, border: "1px solid var(--border)", overflow: "hidden" }}>
                          <div style={{ color: t.isError ? "#f87171" : "#fb923c", fontWeight: 600, wordBreak: "break-word" }}>
                            {t.name}({JSON.stringify(t.args)})
                          </div>
                          <pre style={{ margin: "4px 0 0", overflowX: "auto", maxWidth: "100%", maxHeight: 140, fontSize: 11 }}>
                            {JSON.stringify(t.result, null, 2)}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            ))}
            {sending && <div className="twiggy-thinking" style={{ color: "var(--muted)", fontSize: 13 }}>Genie is thinking & calling MCP tools...</div>}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            style={{ display: "flex", gap: 8, paddingTop: 10, borderTop: "1px solid var(--border)" }}
          >
            <input
              value={input}
              maxLength={1000}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask in English or Hinglish (max 1000 chars)..."
              style={{ ...inputStyle, flex: 1 }}
            />
            <button type="button" onClick={() => toggleVoice(false)} disabled={voiceState === "transcribing"} style={ghostBtn} title="Record voice into input" aria-label="Voice input">
              {listening ? <MicOff size={18} color="#ef4444" /> : <Mic size={18} />}
            </button>
            <button
              type="button"
              onClick={() => {
                if (ttsEnabled && typeof window !== "undefined" && "speechSynthesis" in window) {
                  window.speechSynthesis.cancel();
                }
                setTtsEnabled((v) => !v);
              }}
              style={ghostBtn}
              title={ttsEnabled ? "Mute voice replies" : "Read replies aloud"}
              aria-label={ttsEnabled ? "Mute voice replies" : "Read replies aloud"}
            >
              {ttsEnabled ? <Volume2 size={18} color="#22c55e" /> : <VolumeX size={18} />}
            </button>
            <button type="submit" disabled={sending} style={primaryBtn} aria-label="Send message">
              <Send size={16} />
            </button>
          </form>
        </section>

        {/* Right: Cart, Preview Gate, Orders & Usual */}
        <aside style={{ display: "grid", gap: 16, alignContent: "start" }}>
          <div style={panelStyle}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <strong style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <ShoppingBag size={16} color="#f97316" /> Cart {cart?.restaurantName ? `· ${cart.restaurantName}` : ""}
              </strong>
              {cart && cart.items.length > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 12, color: "var(--muted)" }}>ETA {cart.etaMinutes} min</span>
                  <button onClick={clearCartNow} disabled={cartBusy} style={chipBtn} title="Clear cart">
                    Clear
                  </button>
                </div>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>Cart is empty.</p>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {cart.items.map((item) => (
                  <div key={item.dishId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13 }}>
                    <div>
                      <div>{item.name}</div>
                      <div style={{ color: "var(--muted)", fontSize: 12 }}>Rs {item.price} each</div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <button onClick={() => updateQty(item.dishId, item.quantity - 1)} disabled={cartBusy} style={miniBtn} aria-label="Decrease quantity">-</button>
                      <span>{item.quantity}</span>
                      <button onClick={() => updateQty(item.dishId, item.quantity + 1)} disabled={cartBusy} style={miniBtn} aria-label="Increase quantity">+</button>
                      <button onClick={() => updateQty(item.dishId, 0)} disabled={cartBusy} style={miniBtn} title="Remove" aria-label="Remove item">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
                <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                  <span>Total</span>
                  <span>Rs {cart.total}</span>
                </div>
                {!preview ? (
                  <button onClick={handlePreview} style={primaryBtn}>
                    Preview Order
                  </button>
                ) : (
                  <div style={{ background: "#142018", border: "1px solid #22c55e", borderRadius: 10, padding: 10, display: "grid", gap: 8, fontSize: 13 }}>
                    <div style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                      <CheckCircle2 size={15} color="#22c55e" /> Ready to confirm · Rs {preview.total}
                    </div>
                    <div style={{ color: "var(--muted)", fontSize: 12 }}>
                      Deliver to: {preview.address} · ETA {preview.etaMinutes} min
                    </div>
                    {(preview.requiresHighValueAck || preview.overBudget) && (
                      <label style={{ display: "flex", gap: 6, alignItems: "center", color: "#fde047", fontSize: 12 }}>
                        <input type="checkbox" checked={highValueAck} onChange={(e) => setHighValueAck(e.target.checked)} />
                        I confirm this order {preview.overBudget ? `above my budget of Rs ${preview.budget}` : "above Rs 2000"}
                      </label>
                    )}
                    <button
                      onClick={handlePlaceOrder}
                      disabled={(preview.requiresHighValueAck || preview.overBudget) && !highValueAck}
                      style={primaryBtn}
                    >
                      Confirm & Place Order
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {usuals.length > 0 && (
            <div style={panelStyle}>
              <strong style={{ display: "block", marginBottom: 8, fontSize: 14 }}>Usual Orders</strong>
              <div style={{ display: "grid", gap: 6 }}>
                {usuals.map((u) => (
                  <div key={u.dishId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13 }}>
                    <span>
                      {u.name} <span style={{ color: "var(--muted)", fontSize: 11 }}>({u.restaurantName} · Rs {u.price})</span>
                    </span>
                    <button onClick={() => quickAddUsual(u.dishId)} disabled={cartBusy} style={{ ...chipBtn, whiteSpace: "nowrap" }}>
                      + Add
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={panelStyle}>
            <strong style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8, fontSize: 14 }}>
              <Package size={15} color="#f97316" /> Recent Orders
            </strong>
            {orders.length === 0 ? (
              <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>No orders yet.</p>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {orders.slice(0, 5).map((o) => {
                  const statusColor =
                    o.status === "cancelled"
                      ? "#ef4444"
                      : o.status === "delivered"
                        ? "#22c55e"
                        : "#f97316";
                  return (
                    <div key={o.id} style={{ background: "var(--panel-2)", border: "1px solid var(--border)", borderRadius: 10, padding: 10, fontSize: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600 }}>
                        <span>{o.restaurantName}</span>
                        <span>Rs {o.total}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6, color: "var(--muted)" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          <Clock size={11} />
                          <span style={{ color: statusColor, fontWeight: 600, textTransform: "capitalize" }}>
                            {o.status.replaceAll("_", " ")}
                          </span>
                          <span>· ETA {o.etaMinutes}m</span>
                        </span>
                        {(o.status === "placed" || o.status === "accepted" || o.status === "preparing") && (
                          <button onClick={() => cancelOrderById(o.id)} style={chipBtn}>
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

const panelStyle: React.CSSProperties = {
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: 14,
  padding: 16,
};

const labelStyle: React.CSSProperties = {
  display: "grid",
  gap: 4,
  fontSize: 12,
  color: "var(--muted)",
};

const inputStyle: React.CSSProperties = {
  background: "var(--panel-2)",
  border: "1px solid var(--border)",
  color: "var(--text)",
  borderRadius: 8,
  padding: "9px 12px",
  fontSize: 14,
};

const primaryBtn: React.CSSProperties = {
  background: "var(--accent)",
  color: "#fff",
  border: "none",
  borderRadius: 8,
  padding: "9px 14px",
  fontWeight: 600,
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 6,
};

const ghostBtn: React.CSSProperties = {
  background: "var(--panel-2)",
  color: "var(--text)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  padding: "8px 10px",
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
};

const chipBtn: React.CSSProperties = {
  background: "var(--panel-2)",
  color: "var(--text)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  padding: "4px 10px",
  fontSize: 11,
  cursor: "pointer",
};

const miniBtn: React.CSSProperties = {
  background: "var(--panel-2)",
  color: "var(--text)",
  border: "1px solid var(--border)",
  borderRadius: 6,
  padding: "2px 7px",
  cursor: "pointer",
};

const pillStyle: React.CSSProperties = {
  background: "var(--panel-2)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  padding: "2px 9px",
  fontSize: 12,
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
};
