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

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response(405, { error: "Método não permitido." });

  try {
    const { pin } = await request.json();
    const expectedPin = Deno.env.get("POLL_RELEASE_PIN");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!expectedPin || !supabaseUrl || !serviceRoleKey) {
      return response(500, { error: "A função de liberação não está configurada no servidor." });
    }
    if (typeof pin !== "string" || pin.length < 4 || pin.length > 32 ||
        !constantTimeEqual(pin, expectedPin)) {
      return response(401, { error: "Senha de liberação incorreta." });
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const { data: election, error: electionError } = await supabase
      .from("elections")
      .select("id,title")
      .eq("voting_open", true)
      .maybeSingle();

    if (electionError) throw electionError;
    if (!election) return response(409, { error: "A votação está encerrada. Procure o gestor." });

    // A digitação da senha pelo gestor também permite recuperar a urna caso
    // uma sessão anterior tenha sido abandonada antes do registro do voto.
    await supabase.from("voter_sessions")
      .update({ used_at: new Date().toISOString() })
      .eq("election_id", election.id)
      .is("used_at", null);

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
    console.error("release-voter:", error);
    return response(500, { error: "Não foi possível liberar a votação. Verifique a configuração do servidor." });
  }
});
