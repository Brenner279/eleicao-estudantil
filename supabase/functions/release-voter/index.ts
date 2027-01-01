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

function constantTimeEqual(a: string, b: string) {
  const length = Math.max(a.length, b.length);
  let mismatch = a.length ^ b.length;
  for (let i = 0; i < length; i++) {
    mismatch |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return mismatch === 0;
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
  let stage = "initialization";
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response(405, { error: "Método não permitido." });

  try {
    stage = "read_request";
    const { pin } = await request.json();
    const expectedPin = Deno.env.get("POLL_RELEASE_PIN");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = getServerKey();

    if (!expectedPin || !supabaseUrl || !serviceRoleKey) {
      return response(500, { error: "A função de liberação não está configurada no servidor." });
    }
    if (expectedPin.length < 8) {
      return response(500, { error: "A senha de liberação precisa ter pelo menos 8 caracteres." });
    }
    if (typeof pin !== "string" || pin.length < 8 || pin.length > 32) {
      return response(401, { error: "Senha de liberação incorreta." });
    }

    stage = "create_supabase_client";
    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // Limita tentativas sem armazenar o endereço IP em texto puro.
    // O IP vem do proxy de borda; se não estiver disponível, a limitação é ignorada.
    const remoteIp = request.headers.get("cf-connecting-ip")
      || request.headers.get("x-real-ip")
      || request.headers.get("x-forwarded-for")?.split(",").pop()?.trim();
    let ipHash: string | null = null;
    if (remoteIp) {
      stage = "check_rate_limit";
      ipHash = await sha256(remoteIp + ":" + serviceRoleKey.slice(0, 32));
      const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { count, error: rateError } = await supabase
        .from("release_pin_attempts")
        .select("id", { count: "exact", head: true })
        .eq("ip_hash", ipHash)
        .gte("attempted_at", cutoff);
      if (rateError) throw rateError;
      if ((count || 0) >= 8) {
        return response(429, { error: "Muitas tentativas. Aguarde alguns minutos e tente novamente." });
      }
    }

    stage = "validate_pin";
    if (!constantTimeEqual(pin, expectedPin)) {
      if (ipHash) {
        const { error: attemptError } = await supabase
          .from("release_pin_attempts")
          .insert({ ip_hash: ipHash });
        if (attemptError) throw attemptError;
      }
      return response(401, { error: "Senha de liberação incorreta." });
    }

    if (ipHash) {
      stage = "clear_rate_limit";
      await supabase.from("release_pin_attempts").delete().eq("ip_hash", ipHash);
    }

    stage = "find_open_election";
    const { data: election, error: electionError } = await supabase
      .from("elections")
      .select("id,title")
      .eq("voting_open", true)
      .maybeSingle();

    if (electionError) throw electionError;
    if (!election) return response(409, { error: "A votação está encerrada. Procure o gestor." });

    // A digitação da senha pelo gestor também permite recuperar a urna caso
    // uma sessão anterior tenha sido abandonada antes do registro do voto.
    stage = "invalidate_previous_sessions";
    const { error: invalidateError } = await supabase.from("voter_sessions")
      .update({ used_at: new Date().toISOString() })
      .eq("election_id", election.id)
      .is("used_at", null);
    if (invalidateError) throw invalidateError;

    stage = "load_candidates";
    const { data: candidates, error: candidatesError } = await supabase
      .from("candidates")
      .select("id,name,number,slate,photo_path")
      .eq("election_id", election.id)
      .eq("active", true)
      .order("number", { ascending: true });

    if (candidatesError) throw candidatesError;
    if (!candidates || candidates.length === 0) {
      return response(409, { error: "Não há candidatos ativos cadastrados nesta eleição." });
    }

    stage = "create_voter_session";
    const randomBytes = new Uint8Array(32);
    crypto.getRandomValues(randomBytes);
    const token = Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const tokenHash = await sha256(token);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    const { error: sessionError } = await supabase.from("voter_sessions").insert({
      election_id: election.id,
      token_hash: tokenHash,
      expires_at: expiresAt
    });
    if (sessionError) {
      if (sessionError.code === "23505") {
        return response(409, { error: "A urna já possui uma sessão ativa. Peça ao gestor para liberar novamente." });
      }
      throw sessionError;
    }

    const candidatesWithPhotos = candidates.map((candidate) => ({
      ...candidate,
      photoUrl: candidate.photo_path
        ? supabase.storage.from("candidate-photos").getPublicUrl(candidate.photo_path).data.publicUrl
        : null
    }));

    return response(200, {
      token,
      electionTitle: election.title,
      candidates: candidatesWithPhotos
    });
  } catch (error) {
    const detail = error && typeof error === "object"
      ? {
          name: "name" in error ? error.name : undefined,
          message: "message" in error ? error.message : String(error),
          code: "code" in error ? error.code : undefined,
          details: "details" in error ? error.details : undefined,
          hint: "hint" in error ? error.hint : undefined
        }
      : { message: String(error) };
    console.error("release-voter failure", JSON.stringify({ stage, ...detail }));
    return response(500, { error: "Não foi possível liberar a votação. Verifique os logs do servidor.", stage });

  }
});
