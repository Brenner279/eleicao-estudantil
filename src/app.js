import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_ANON_KEY, STORAGE_BUCKET } from "./config.js";

const $ = (id) => document.getElementById(id);
const state = {
  supabase: null,
  configured: false,
  election: null,
  elections: [],
  candidates: [],
  voterToken: null,
  typedNumber: "",
  currentChoice: null,
  adminUser: null,
  editingCandidate: null,
  selectedPhoto: null,
  toastTimer: null
};

function switchScreen(name) {
  document.querySelectorAll(".screen").forEach((screen) => screen.classList.remove("active"));
  const target = $("screen-" + name);
  if (target) target.classList.add("active");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function notify(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function setError(id, message) {
  $(id).textContent = message || "";
}

function isConfigured() {
  return SUPABASE_URL && SUPABASE_ANON_KEY &&
    !SUPABASE_URL.includes("SEU-PROJETO") &&
    !SUPABASE_ANON_KEY.includes("SUA_CHAVE") &&
    SUPABASE_URL.startsWith("https://");
}

function initSupabase() {
  state.configured = isConfigured();
  if (state.configured) {
    state.supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
  }
}

function requireSupabase() {
  if (!state.configured || !state.supabase) {
    notify("Configure a URL e a chave pública do Supabase em src/config.js.");
    return false;
  }
  return true;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  }[char]));
}

function publicPhotoUrl(path) {
  if (!path || !state.supabase) return "";
  return state.supabase.storage.from(STORAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}

function showModal(title, copy, confirmLabel) {
  return new Promise((resolve) => {
    $("modal-title").textContent = title;
    $("modal-copy").textContent = copy;
    $("modal-confirm").textContent = confirmLabel || "Confirmar";
    $("confirm-modal").hidden = false;
    const finish = (value) => {
      $("confirm-modal").hidden = true;
      $("modal-confirm").onclick = null;
      $("modal-cancel").onclick = null;
      resolve(value);
    };
    $("modal-confirm").onclick = () => finish(true);
    $("modal-cancel").onclick = () => finish(false);
  });
}

async function getAdminIdentity(user) {
  if (!user) return false;
  const { data, error } = await state.supabase
    .from("admin_users")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) {
    throw new Error("Não foi possível verificar a permissão administrativa. Confira as políticas do banco.");
  }
  return Boolean(data);
}

async function loadOrCreateElection() {
  // Prioriza uma votação que ainda esteja aberta; caso contrário, carrega a mais recente.
  const { data: opened, error: openError } = await state.supabase
    .from("elections")
    .select("*")
    .eq("voting_open", true)
    .limit(1)
    .maybeSingle();
  if (openError) throw openError;
  if (opened) {
    state.election = opened;
    return opened;
  }

  const { data: existing, error } = await state.supabase
    .from("elections")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (existing) {
    state.election = existing;
    return existing;
  }

  const { data: created, error: createError } = await state.supabase
    .from("elections")
    .insert({ title: "Eleição Estudantil", voting_open: false })
    .select("*")
    .single();
  if (createError) throw createError;
  state.election = created;
  return created;
}

async function enterAdmin(user) {
  try {
    const authorized = await getAdminIdentity(user);
    if (!authorized) {
      await state.supabase.auth.signOut();
      setError("admin-login-error", "Esta conta não está autorizada como gestora da eleição.");
      return;
    }
    state.adminUser = user;
    await loadOrCreateElection();
    await refreshAdminData();
    switchScreen("admin");
  } catch (error) {
    setError("admin-login-error", error.message || "Não foi possível abrir o painel administrativo.");
  }
}

async function refreshAdminData() {
  if (!state.election) await loadOrCreateElection();
  const [candidateResult, voteResult, electionsResult, allVotesResult, allCandidatesResult] = await Promise.all([
    state.supabase.from("candidates").select("*").eq("election_id", state.election.id).order("number"),
    state.supabase.from("votes").select("candidate_id,vote_type").eq("election_id", state.election.id),
    state.supabase.from("elections").select("id,title,voting_open,created_at").order("created_at", { ascending: false }),
    state.supabase.from("votes").select("election_id"),
    state.supabase.from("candidates").select("election_id")
  ]);
  for (const result of [candidateResult, voteResult, electionsResult, allVotesResult, allCandidatesResult]) {
    if (result.error) throw result.error;
  }

  const voteCounts = new Map();
  (allVotesResult.data || []).forEach((vote) => {
    voteCounts.set(vote.election_id, (voteCounts.get(vote.election_id) || 0) + 1);
  });
  const candidateCounts = new Map();
  (allCandidatesResult.data || []).forEach((candidate) => {
    candidateCounts.set(candidate.election_id, (candidateCounts.get(candidate.election_id) || 0) + 1);
  });
  state.elections = (electionsResult.data || []).map((election) => ({
    ...election,
    vote_count: voteCounts.get(election.id) || 0,
    candidate_count: candidateCounts.get(election.id) || 0
  }));
  state.candidates = candidateResult.data || [];
  renderAdmin(candidateResult.data || [], voteResult.data || []);
}

function renderAdmin(candidates, votes) {
  $("admin-election-title").textContent = state.election.title;
  $("election-title-input").value = state.election.title;
  const open = state.election.voting_open;
  $("election-state").classList.toggle("open", open);
  $("election-state").innerHTML = "<i></i>" + (open ? " Eleição aberta" : " Eleição encerrada");
  const electionHasVotes = votes.length > 0;
  $("toggle-election").textContent = open ? "Encerrar votação" : "Abrir votação";
  $("toggle-election").hidden = !open && electionHasVotes;
  $("toggle-election").disabled = false;
  $("stat-total").textContent = votes.length;
  $("stat-candidates").textContent = candidates.filter((c) => c.active).length;
  $("stat-blank").textContent = votes.filter((v) => v.vote_type === "blank").length;
  $("stat-null").textContent = votes.filter((v) => v.vote_type === "null").length;
  $("candidate-count-pill").textContent = candidates.filter((c) => c.active).length + " ativos";
  renderCandidateList(candidates.filter((c) => c.active));
  renderResults(candidates, votes);
  $("create-election").disabled = open;
  $("new-election-help").textContent = open
    ? "Encerre a votação atual antes de cadastrar uma nova."
    : "Cada nova votação terá candidatos, contagem e resultado independentes.";
  renderElectionHistory(state.elections);
}

function renderCandidateList(candidates) {
  const container = $("candidate-list");
  if (!candidates.length) {
    container.innerHTML = '<div class="empty-state">Nenhum candidato ativo. Cadastre o primeiro participante acima.</div>';
    return;
  }
  container.innerHTML = candidates.map((candidate) => {
    const photo = publicPhotoUrl(candidate.photo_path);
    return '<div class="candidate-row">' +
      (photo ? '<img src="' + escapeHtml(photo) + '" alt="Foto de ' + escapeHtml(candidate.name) + '">' : '<div class="candidate-avatar">◉</div>') +
      '<div class="candidate-row-main"><strong>' + escapeHtml(candidate.name) + '</strong><small>' + escapeHtml(candidate.slate || "Sem identificação de chapa") + '</small></div>' +
      '<span class="candidate-row-number">' + escapeHtml(candidate.number) + '</span>' +
      '<div class="row-actions"><button type="button" class="small-action" data-edit="' + candidate.id + '">Editar</button><button type="button" class="small-action remove" data-remove="' + candidate.id + '">Remover</button></div>' +
      '</div>';
  }).join("");
  container.querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", () => beginEditCandidate(button.dataset.edit));
  });
  container.querySelectorAll("[data-remove]").forEach((button) => {
    button.addEventListener("click", () => deactivateCandidate(button.dataset.remove));
  });
}

function renderResults(candidates, votes, listElement = $("results-list"), totalElement = $("results-total")) {
  const countByCandidate = new Map();
  votes.forEach((vote) => {
    if (vote.candidate_id) countByCandidate.set(vote.candidate_id, (countByCandidate.get(vote.candidate_id) || 0) + 1);
  });
  const rows = candidates.map((candidate) => ({
    label: candidate.name,
    number: candidate.number,
    count: countByCandidate.get(candidate.id) || 0
  }));
  rows.push({ label: "Votos em branco", number: "BR", count: votes.filter((v) => v.vote_type === "blank").length });
  rows.push({ label: "Votos nulos", number: "NU", count: votes.filter((v) => v.vote_type === "null").length });
  rows.sort((a, b) => b.count - a.count);
  const total = votes.length;
  totalElement.textContent = total;
  listElement.innerHTML = rows.map((row) => {
    const percent = total ? (row.count / total) * 100 : 0;
    return '<div class="result-item"><div class="result-label"><b>' + escapeHtml(row.number) + '</b><span>' + escapeHtml(row.label) + '</span></div><strong class="result-value">' + row.count + '</strong><div class="result-track"><div class="result-bar" style="width:' + percent.toFixed(2) + '%"></div></div></div>';
  }).join("");
}

function renderElectionHistory(elections) {
  const container = $("election-history-list");
  if (!container) return;
  if (!elections.length) {
    container.innerHTML = '<div class="empty-state">Nenhuma votação cadastrada.</div>';
    return;
  }
  container.innerHTML = elections.map((election) => {
    const created = new Date(election.created_at).toLocaleString("pt-BR");
    const isCurrent = state.election && state.election.id === election.id;
    const status = election.voting_open ? "Em andamento" : "Encerrada";
    return '<article class="archive-row">' +
      '<div class="archive-main"><strong>' + escapeHtml(election.title) + '</strong>' +
      '<small>' + escapeHtml(created) + (isCurrent ? ' • Votação selecionada' : '') + '</small>' +
      '<span class="archive-meta">' + status + ' · ' + election.vote_count + ' votos · ' + election.candidate_count + ' candidatos</span></div>' +
      '<div class="archive-actions"><button type="button" class="small-action" data-view-election="' + election.id + '">Ver apuração</button>' +
      (election.voting_open
        ? '<button type="button" class="small-action" disabled>Em andamento</button>'
        : '<button type="button" class="small-action" data-reopen-election="' + election.id + '">Reabrir votação</button><button type="button" class="small-action remove" data-delete-election="' + election.id + '">Excluir</button>') +
      '</div><div class="archive-detail" id="archive-detail-' + election.id + '" hidden>' +
      '<div class="archive-detail-head"><span>RESULTADO DA VOTAÇÃO</span><strong>Total: <b class="archive-results-total">0</b></strong></div>' +
      '<div class="archive-results-list results-list"></div></div></article>';
  }).join("");

  container.querySelectorAll("[data-view-election]").forEach((button) => {
    button.addEventListener("click", () => viewElectionResult(button.dataset.viewElection, button));
  });
  container.querySelectorAll("[data-delete-election]").forEach((button) => {
    button.addEventListener("click", () => deleteElectionArchive(button.dataset.deleteElection));
  });
  container.querySelectorAll("[data-reopen-election]").forEach((button) => {
    button.addEventListener("click", () => reopenArchivedElection(button.dataset.reopenElection, button));
  });
}

async function viewElectionResult(id, button) {
  const detail = $("archive-detail-" + id);
  if (!detail) return;
  if (!detail.hidden) {
    detail.hidden = true;
    button.textContent = "Ver apuração";
    return;
  }

  button.disabled = true;
  button.textContent = "Carregando...";
  try {
    const [candidateResult, voteResult] = await Promise.all([
      state.supabase.from("candidates").select("*").eq("election_id", id).order("number"),
      state.supabase.from("votes").select("candidate_id,vote_type").eq("election_id", id)
    ]);
    if (candidateResult.error) throw candidateResult.error;
    if (voteResult.error) throw voteResult.error;
    const total = detail.querySelector(".archive-results-total");
    const list = detail.querySelector(".archive-results-list");
    renderResults(candidateResult.data || [], voteResult.data || [], list, total);
    detail.hidden = false;
    button.textContent = "Ocultar apuração";
  } catch (error) {
    notify(error.message || "Não foi possível carregar o resultado arquivado.");
    button.textContent = "Ver apuração";
  } finally {
    button.disabled = false;
  }
}

async function reopenArchivedElection(id, button) {
  const election = state.elections.find((item) => item.id === id);
  if (!election || election.voting_open) return;

  const anotherElectionIsOpen = state.elections.some((item) => item.voting_open && item.id !== id);
  if (anotherElectionIsOpen) {
    notify("Encerre a votação que está em andamento antes de reabrir esta votação anterior.");
    return;
  }

  const approved = await showModal(
    "Reabrir votação anterior",
    'A votação "' + election.title + '" será retomada com seus candidatos originais. Os ' +
      election.vote_count + " voto(s) já registrados serão preservados. A votação atual, se houver, deverá estar encerrada.",
    "Reabrir esta votação"
  );
  if (!approved) return;

  button.disabled = true;
  button.textContent = "Reabrindo...";
  try {
    const { data: candidates, error: candidateError } = await state.supabase
      .from("candidates")
      .select("id,active")
      .eq("election_id", id)
      .eq("active", true);
    if (candidateError) throw candidateError;
    if (!candidates || candidates.length === 0) {
      throw new Error("Esta votação não possui candidatos ativos. Edite os candidatos antes de reabri-la.");
    }

    const { data, error } = await state.supabase.from("elections")
      .update({ voting_open: true })
      .eq("id", id)
      .eq("voting_open", false)
      .select("*")
      .single();
    if (error) throw error;

    state.election = data;
    resetCandidateForm();
    await refreshAdminData();
    notify('Votação "' + data.title + '" reaberta. A contagem anterior foi preservada.');
  } catch (error) {
    notify(error.message || "Não foi possível reabrir a votação.");
    button.disabled = false;
    button.textContent = "Reabrir votação";
  }
}

async function deleteElectionArchive(id) {
  const election = state.elections.find((item) => item.id === id);
  if (!election || election.voting_open) return;
  const approved = await showModal(
    "Excluir votação arquivada",
    'A votação "' + election.title + '" e seus dados — candidatos, votos e apuração — serão excluídos permanentemente. Esta ação não pode ser desfeita.',
    "Excluir votação"
  );
  if (!approved) return;

  try {
    const { error } = await state.supabase.rpc("delete_election_archive", { p_election_id: id });
    if (error) throw error;
    if (state.election && state.election.id === id) {
      state.election = null;
      await loadOrCreateElection();
    }
    await refreshAdminData();
    notify("Votação arquivada excluída.");
  } catch (error) {
    notify(error.message || "Não foi possível excluir. Confirme se a atualização do banco foi executada.");
  }
}

async function startVoterSession(pin) {
  const { data, error } = await state.supabase.functions.invoke("release-voter", {
    body: { pin }
  });
  if (error) {
    let message = error.message || "Não foi possível liberar a urna.";
    if (error.context && typeof error.context.json === "function") {
      try {
        const body = await error.context.json();
        if (body.error) message = body.error;
      } catch (_) { /* resposta sem JSON */ }
    }
    throw new Error(message);
  }
  if (!data || !data.token || !Array.isArray(data.candidates)) {
    throw new Error("Resposta inválida do servidor de votação.");
  }
  state.voterToken = data.token;
  state.candidates = data.candidates;
  state.typedNumber = "";
  state.currentChoice = null;
  $("vote-election-title").textContent = data.electionTitle || "Escolha seu candidato";
  renderBallot();
  switchScreen("vote");
}

function renderBallot() {
  const typed = state.typedNumber;
  const candidate = state.candidates.find((item) => String(item.number) === typed);
  state.currentChoice = candidate ? { type: "candidate", candidate } : null;
  $("candidate-preview").hidden = Boolean(candidate);
  $("candidate-info").hidden = !candidate;
  $("number-slots").innerHTML = Array.from({ length: Math.max(3, typed.length) }, (_, index) =>
    "<span>" + escapeHtml(typed[index] || "") + "</span>"
  ).join("");
  if (candidate) {
    $("candidate-photo").src = candidate.photoUrl || "";
    $("candidate-photo").alt = "Foto de " + candidate.name;
    $("candidate-name").textContent = candidate.name;
    $("candidate-slate").textContent = candidate.slate || "Candidato(a)";
    $("candidate-number").textContent = candidate.number;
    $("ballot-instruction").textContent = "Confira a foto, o nome e o número. Depois, pressione CONFIRMA.";
  } else {
    $("preview-hint").textContent = typed
      ? (state.candidates.some((item) => String(item.number).startsWith(typed))
        ? "Continue digitando o número do candidato."
        : "CANDIDATO NÃO EXISTE OU NÚMERO ERRADO.")
      : "Digite o número para identificar o candidato.";
    $("ballot-instruction").textContent = typed
      ? "CANDIDATO NÃO EXISTE OU NÚMERO ERRADO. Pressione CORRIGE e digite novamente."
      : "Digite o número do candidato e confira a identificação na tela.";
  }
}

function resetBallot() {
  state.typedNumber = "";
  state.currentChoice = null;
  renderBallot();
}

function playFinishSound() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const notes = [
      { frequency: 740, start: 0 },
      { frequency: 980, start: 0.2 },
      { frequency: 740, start: 0.42 }
    ];
    notes.forEach((note) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "triangle";
      oscillator.frequency.value = note.frequency;
      gain.gain.setValueAtTime(0.0001, context.currentTime + note.start);
      gain.gain.exponentialRampToValueAtTime(0.42, context.currentTime + note.start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + note.start + 0.2);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(context.currentTime + note.start);
      oscillator.stop(context.currentTime + note.start + 0.23);
    });
    setTimeout(() => context.close(), 900);
  } catch (_) { /* áudio indisponível no dispositivo */ }
}

async function submitVote(choice) {
  if (!state.voterToken) {
    notify("Sessão de votação não encontrada. Solicite nova liberação ao gestor.");
    switchScreen("unlock");
    return;
  }
  const confirmCopy = choice.type === "candidate"
    ? "Você escolheu " + choice.candidate.name + ", número " + choice.candidate.number + ". Confirma seu voto?"
    : (choice.type === "blank" ? "Confirma o voto em branco?" : "O número digitado não corresponde a um candidato. Confirma o voto nulo?");
  const approved = await showModal("Confirme seu voto", confirmCopy, "CONFIRMAR VOTO");
  if (!approved) return;
  const button = $("modal-confirm");
  void button;
  try {
    const { data, error } = await state.supabase.functions.invoke("cast-vote", {
      body: {
        token: state.voterToken,
        voteType: choice.type,
        candidateNumber: choice.type === "candidate" ? choice.candidate.number : null
      }
    });
    if (error) {
      let message = error.message || "Não foi possível registrar o voto.";
      if (error.context && typeof error.context.json === "function") {
        try {
          const body = await error.context.json();
          if (body.error) message = body.error;
        } catch (_) { /* resposta sem JSON */ }
      }
      throw new Error(message);
    }
    if (!data || !data.success) throw new Error((data && data.error) || "Voto não confirmado pelo servidor.");
    state.voterToken = null;
    state.currentChoice = null;
    state.typedNumber = "";
    switchScreen("finish");
    playFinishSound();
  } catch (error) {
    notify(error.message || "Falha ao registrar o voto.");
  }
}

async function saveCandidate(event) {
  event.preventDefault();
  setError("candidate-form-error", "");
  const number = $("candidate-number-input").value.trim();
  const name = $("candidate-name-input").value.trim();
  const slate = $("candidate-slate-input").value.trim();
  const file = state.selectedPhoto;
  const edit = state.editingCandidate;
  if (!/^\d{1,6}$/.test(number)) {
    setError("candidate-form-error", "Informe um número de 1 a 6 dígitos.");
    return;
  }
  if (!name) {
    setError("candidate-form-error", "Informe o nome do candidato.");
    return;
  }
  if (!edit && !file) {
    setError("candidate-form-error", "Adicione uma foto para o candidato.");
    return;
  }
  if (file && file.size > 5 * 1024 * 1024) {
    setError("candidate-form-error", "A foto deve ter no máximo 5 MB.");
    return;
  }
  $("candidate-save").disabled = true;
  $("candidate-save").textContent = "Salvando...";
  try {
    let photoPath = edit ? edit.photo_path : null;
    if (file) {
      const extension = file.name.split(".").pop().toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
      const path = state.election.id + "/" + crypto.randomUUID() + "." + extension;
      const { error: uploadError } = await state.supabase.storage.from(STORAGE_BUCKET).upload(path, file, {
        cacheControl: "3600",
        upsert: false,
        contentType: file.type
      });
      if (uploadError) throw uploadError;
      photoPath = path;
    }
    const payload = {
      election_id: state.election.id,
      number,
      name,
      slate: slate || null,
      photo_path: photoPath,
      active: true
    };
    const result = edit
      ? await state.supabase.from("candidates").update(payload).eq("id", edit.id)
      : await state.supabase.from("candidates").insert(payload);
    if (result.error) throw result.error;
    resetCandidateForm();
    await refreshAdminData();
    notify(edit ? "Candidato atualizado." : "Candidato cadastrado.");
  } catch (error) {
    const message = error.message || "Não foi possível salvar o candidato.";
    setError("candidate-form-error", message.includes("duplicate") || message.includes("unique")
      ? "Este número já está cadastrado nesta eleição."
      : message);
  } finally {
    $("candidate-save").disabled = false;
    $("candidate-save").textContent = state.editingCandidate ? "Salvar alterações" : "Adicionar candidato";
  }
}

function resetCandidateForm() {
  $("candidate-form").reset();
  $("candidate-id").value = "";
  $("photo-preview").hidden = true;
  $("photo-preview").src = "";
  $("photo-placeholder").hidden = false;
  $("candidate-cancel").hidden = true;
  $("candidate-save").textContent = "Adicionar candidato";
  state.editingCandidate = null;
  state.selectedPhoto = null;
  setError("candidate-form-error", "");
}

function beginEditCandidate(id) {
  const candidate = state.candidates.find((item) => item.id === id);
  if (!candidate) return;
  state.editingCandidate = candidate;
  $("candidate-id").value = candidate.id;
  $("candidate-number-input").value = candidate.number;
  $("candidate-name-input").value = candidate.name;
  $("candidate-slate-input").value = candidate.slate || "";
  $("candidate-save").textContent = "Salvar alterações";
  $("candidate-cancel").hidden = false;
  if (candidate.photo_path) {
    $("photo-preview").src = publicPhotoUrl(candidate.photo_path);
    $("photo-preview").hidden = false;
    $("photo-placeholder").hidden = true;
  }
  state.selectedPhoto = null;
  window.scrollTo({ top: $("candidate-form").getBoundingClientRect().top + window.scrollY - 90, behavior: "smooth" });
}

async function deactivateCandidate(id) {
  const candidate = state.candidates.find((item) => item.id === id);
  if (!candidate) return;
  const approved = await showModal("Remover candidato", "O candidato " + candidate.name + " deixará de aparecer na votação. Os votos já registrados serão preservados.", "Remover candidato");
  if (!approved) return;
  const { error } = await state.supabase.from("candidates").update({ active: false }).eq("id", id);
  if (error) {
    notify(error.message || "Não foi possível remover o candidato.");
    return;
  }
  await refreshAdminData();
  notify("Candidato removido da votação. O histórico de votos foi preservado.");
}

async function toggleElection() {
  const currentlyOpen = state.election.voting_open;
  const currentSummary = state.elections.find((item) => item.id === state.election.id);
  const electionHasVotes = Boolean(currentSummary && currentSummary.vote_count > 0);

  if (currentlyOpen) {
    const approved = await showModal(
      "Encerrar votação",
      "Os alunos não poderão iniciar novas sessões de votação após o encerramento. O resultado ficará salvo no histórico.",
      "Encerrar eleição"
    );
    if (!approved) return;
  } else {
    if (electionHasVotes) {
      notify("Use o botão Reabrir votação no registro correspondente do histórico.");
      return;
    }
    const activeCandidates = state.candidates.filter((candidate) => candidate.active);
    if (!activeCandidates.length) {
      notify("Cadastre pelo menos um candidato antes de abrir a votação.");
      return;
    }
    const approved = await showModal(
      "Abrir votação",
      "A urna ficará disponível para os alunos que tiverem a senha de liberação.",
      "Abrir eleição"
    );
    if (!approved) return;
  }
  const { data, error } = await state.supabase.from("elections")
    .update({ voting_open: !currentlyOpen })
    .eq("id", state.election.id)
    .select("*")
    .single();
  if (error) {
    notify(error.message || "Não foi possível alterar o estado da eleição.");
    return;
  }
  state.election = data;
  await refreshAdminData();
  notify(data.voting_open ? "Votação aberta." : "Votação encerrada.");
}

async function saveElectionTitle() {
  const title = $("election-title-input").value.trim();
  if (!title) {
    notify("Informe o nome da eleição.");
    return;
  }
  const { data, error } = await state.supabase.from("elections")
    .update({ title })
    .eq("id", state.election.id)
    .select("*")
    .single();
  if (error) {
    notify(error.message || "Não foi possível salvar o nome.");
    return;
  }
  state.election = data;
  $("admin-election-title").textContent = title;
  $("vote-election-title").textContent = title;
  await refreshAdminData();
  notify("Nome da eleição atualizado.");
}


async function createElection() {
  const title = $("new-election-title").value.trim();
  if (!title) {
    notify("Informe o nome da nova votação.");
    $("new-election-title").focus();
    return;
  }
  if ((state.election && state.election.voting_open) || state.elections.some((item) => item.voting_open)) {
    notify("Encerre a votação atual antes de cadastrar outra.");
    return;
  }
  const approved = await showModal(
    "Criar nova votação",
    'Será criada uma votação chamada "' + title + '". Ela começará sem candidatos e com a contagem zerada. As votações anteriores continuarão salvas.',
    "Criar votação"
  );
  if (!approved) return;

  $("create-election").disabled = true;
  try {
    const { data, error } = await state.supabase.from("elections")
      .insert({ title, voting_open: false })
      .select("*")
      .single();
    if (error) throw error;
    state.election = data;
    resetCandidateForm();
    $("new-election-title").value = "";
    await refreshAdminData();
    window.scrollTo({ top: 0, behavior: "smooth" });
    notify("Nova votação criada. Cadastre os candidatos desta votação.");
  } catch (error) {
    notify(error.message || "Não foi possível criar a nova votação.");
  } finally {
    $("create-election").disabled = Boolean(state.election && state.election.voting_open);
  }
}

function bindEvents() {
  $("go-vote").addEventListener("click", () => {
    if (!requireSupabase()) return;
    setError("unlock-error", "");
    $("release-pin").value = "";
    $("unlock-description").textContent = "O gestor deve informar a senha para liberar a votação do próximo aluno.";
    switchScreen("unlock");
    $("release-pin").focus();
  });

  $("go-admin").addEventListener("click", async () => {
    if (!requireSupabase()) return;
    setError("admin-login-error", "");
    const { data } = await state.supabase.auth.getSession();
    if (data.session) {
      await enterAdmin(data.session.user);
    } else {
      switchScreen("admin-login");
    }
  });

  $("home-button").addEventListener("click", () => {
    if ($("screen-admin").classList.contains("active")) {
      notify("Use o botão Sair da administração para encerrar sua sessão.");
      return;
    }
    switchScreen("home");
  });
  $("unlock-back").addEventListener("click", () => switchScreen("home"));
  $("admin-back").addEventListener("click", () => switchScreen("home"));
  $("unlock-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireSupabase()) return;
    setError("unlock-error", "");
    $("unlock-submit").disabled = true;
    $("unlock-submit").textContent = "Validando senha...";
    try {
      await startVoterSession($("release-pin").value);
      $("release-pin").value = "";
    } catch (error) {
      setError("unlock-error", error.message || "Senha incorreta ou votação indisponível.");
    } finally {
      $("unlock-submit").disabled = false;
      $("unlock-submit").innerHTML = 'Liberar votação <span>→</span>';
    }
  });

  $("keypad").addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.digit !== undefined) {
      if (state.typedNumber.length >= 6) return;
      state.typedNumber += button.dataset.digit;
      renderBallot();
      return;
    }
    if (button.dataset.action === "clear") {
      resetBallot();
      return;
    }
    if (button.dataset.action === "confirm") {
      if (!state.typedNumber) {
        notify("Digite o número do candidato ou escolha voto em branco.");
        return;
      }
      const candidate = state.candidates.find((item) => String(item.number) === state.typedNumber);
      if (!candidate) {
        notify("CANDIDATO NÃO EXISTE OU NÚMERO ERRADO.");
        return;
      }
      await submitVote({ type: "candidate", candidate });
    }
  });

  $("blank-vote").addEventListener("click", () => submitVote({ type: "blank" }));
  $("next-voter").addEventListener("click", () => {
    $("release-pin").value = "";
    setError("unlock-error", "");
    $("unlock-description").textContent = "Informe a senha do gestor para liberar a urna para o próximo aluno.";
    switchScreen("unlock");
    $("release-pin").focus();
  });
  $("finish-home").addEventListener("click", () => switchScreen("home"));

  $("admin-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireSupabase()) return;
    setError("admin-login-error", "");
    $("admin-login-submit").disabled = true;
    $("admin-login-submit").textContent = "Autenticando...";
    const { data, error } = await state.supabase.auth.signInWithPassword({
      email: $("admin-email").value.trim(),
      password: $("admin-password").value
    });
    $("admin-login-submit").disabled = false;
    $("admin-login-submit").innerHTML = 'Entrar no painel <span>→</span>';
    if (error) {
      setError("admin-login-error", "E-mail ou senha inválidos.");
      return;
    }
    await enterAdmin(data.user);
  });

  $("admin-logout").addEventListener("click", async () => {
    await state.supabase.auth.signOut();
    state.adminUser = null;
    state.election = null;
    switchScreen("home");
    notify("Sessão administrativa encerrada.");
  });

  $("candidate-form").addEventListener("submit", saveCandidate);
  $("candidate-cancel").addEventListener("click", resetCandidateForm);
  $("candidate-photo-file").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    state.selectedPhoto = file || null;
    if (file) {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        setError("candidate-form-error", "Use uma imagem JPG, PNG ou WEBP.");
        event.target.value = "";
        state.selectedPhoto = null;
        return;
      }
      $("photo-preview").src = URL.createObjectURL(file);
      $("photo-preview").hidden = false;
      $("photo-placeholder").hidden = true;
    }
  });
  $("toggle-election").addEventListener("click", toggleElection);
  $("save-election-title").addEventListener("click", saveElectionTitle);
  $("create-election").addEventListener("click", createElection);
  $("refresh-results").addEventListener("click", async () => {
    try {
      await refreshAdminData();
      notify("Apuração atualizada.");
    } catch (error) {
      notify(error.message || "Não foi possível atualizar os resultados.");
    }
  });
}

function setupKeyboardVoting() {
  document.addEventListener("keydown", (event) => {
    if (!$("screen-vote").classList.contains("active")) return;
    if (/^\d$/.test(event.key)) {
      if (state.typedNumber.length < 6) {
        state.typedNumber += event.key;
        renderBallot();
      }
    } else if (event.key === "Backspace" || event.key === "Escape") {
      resetBallot();
    } else if (event.key === "Enter") {
      const candidate = state.candidates.find((item) => String(item.number) === state.typedNumber);
      if (!state.typedNumber) return;
      if (!candidate) {
        notify("CANDIDATO NÃO EXISTE OU NÚMERO ERRADO.");
        return;
      }
      submitVote({ type: "candidate", candidate });
    }
  });
}

function boot() {
  initSupabase();
  bindEvents();
  setupKeyboardVoting();
  if (!state.configured) {
    console.info("Configure src/config.js com a URL e a chave pública do Supabase.");
  }
}

boot();
