import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function getServerKey() {
  // Supabase fornece as novas Secret Keys em um JSON por nome (normalmente "default").
  const secretKeysJson = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeysJson) {
    try {
      const keys = JSON.parse(secretKeysJson);
      const key = keys.default || Object.values(keys)[0];
      if (typeof key === "string" && key.length > 0) return key;
    } catch (error) {
      console.error("Não foi possível interpretar SUPABASE_SECRET_KEYS.");
    }
  }
  // Compatibilidade com projetos que ainda usam a chave legada.
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response(405, { error: "Método não permitido." });

  try {
    const body = await request.json();
    const token = body?.token;
    const voteType = body?.voteType;
    const candidateNumber = body?.candidateNumber ?? null;

    if (typeof token !== "string" || token.length !== 64) {
      return response(400, { error: "Sessão de votação inválida. Solicite nova liberação." });
    }
    if (!["candidate", "blank", "null"].includes(voteType)) {
      return response(400, { error: "Tipo de voto inválido." });
    }
    if (voteType === "candidate" &&
        (typeof candidateNumber !== "string" || !/^\d{1,6}$/.test(candidateNumber))) {
      return response(400, { error: "Número do candidato inválido." });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = getServerKey();
    if (!supabaseUrl || !serviceRoleKey) {
      return response(500, { error: "A função de votação não está configurada no servidor." });
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const tokenHash = await sha256(token);
    const { data, error } = await supabase.rpc("cast_vote_secure", {
      p_token_hash: tokenHash,
      p_vote_type: voteType,
      p_candidate_number: candidateNumber
    });

    if (error) {
      console.error("cast-vote:", error.message);
      return response(409, { error: "Este voto não pôde ser registrado. A sessão pode ter expirado, sido utilizada ou a votação foi encerrada." });
    }
    if (data !== true) return response(409, { error: "O servidor não confirmou o registro do voto." });

    return response(200, { success: true });
  } catch (error) {
    console.error("cast-vote:", error);
    return response(500, { error: "Não foi possível registrar o voto. Solicite ajuda ao gestor." });
  }
});
