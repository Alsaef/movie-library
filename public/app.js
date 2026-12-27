const app = document.getElementById("app");
const searchInput = document.getElementById("search");
const CHUNK = 16 * 1024 * 1024; // 16 MiB per R2 part (min part size is 5 MiB)
let moviesCache = [];
let activeGenre = "All";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtSize = (n) => !n ? "—" : n > 1e9 ? (n / 1e9).toFixed(2) + " GB" : (n / 1e6).toFixed(1) + " MB";
const sourceLabel = (m) => m.source === "drive" ? "Google Drive" : fmtSize(m.size);

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- public pages ----------
async function homePage() {
  // Keep whatever is already on screen while refreshing (no loading flash).
  if (!moviesCache.length) {
    app.innerHTML = `<p class="muted center" style="padding:60px">Loading movies...</p>`;
  }
  try {
    const q = searchInput.value.trim();
    let movies;
    if (!q && window.__moviesFetch) {
      // Fetch started in <head>, in parallel with CSS/JS download.
      const preloaded = await window.__moviesFetch;
      window.__moviesFetch = null;
      movies = preloaded?.movies ?? (await api("/api/movies")).movies;
    } else {
      movies = (await api("/api/movies" + (q ? `?q=${encodeURIComponent(q)}` : ""))).movies;
    }
    moviesCache = movies;
    renderHome(movies);
  } catch (e) { app.innerHTML = `<p class="error center">${esc(e.message)}</p>`; }
}

function renderHome(movies) {
    if (!movies.length) {
      app.innerHTML = `<div class="empty"><div class="big">🎬</div><h1>No movies yet</h1>
        <p>Check back soon.</p></div>`;
      return;
    }
    const genres = ["All", ...new Set(movies.map((m) => m.genre).filter(Boolean))];
    if (!genres.includes(activeGenre)) activeGenre = "All";
    const shown = activeGenre === "All" ? movies : movies.filter((m) => m.genre === activeGenre);
    const hero = movies[0];
    app.innerHTML = `
      <section class="hero">
        ${hero.poster ? `<img class="bg" src="${esc(hero.poster)}" alt="">` : ""}
        <div class="hero-content">
          <div class="eyebrow">★ Featured</div>
          <h1>${esc(hero.title)}</h1>
          <p class="muted">${esc(hero.year || "")} ${esc(hero.genre)} · ${sourceLabel(hero)}</p>
          <p>${esc(hero.description || "Watch online now — no login needed.")}</p>
          <a class="btn" href="#/watch/${hero.id}">▶ Watch Now</a>
        </div>
      </section>
      <div class="section-head"><h2>All Movies</h2><span class="muted">${shown.length} titles</span></div>
      ${genres.length > 1 ? `<div class="chips">${genres.map((g) =>
        `<button class="chip ${g === activeGenre ? "active" : ""}" data-genre="${esc(g)}">${esc(g)}</button>`).join("")}</div>` : ""}
      <div class="grid">${shown.map((m) => `
        <article class="card" onclick="location.hash='#/watch/${m.id}'">
          <div class="poster">${m.poster ? `<img src="${esc(m.poster)}" alt="" loading="lazy">` : "🎬"}
            <div class="play"><span>▶</span></div></div>
          <div class="card-body"><h3>${esc(m.title)}</h3>
          <div class="muted small">${esc(m.year || "")} ${esc(m.genre)} · ${sourceLabel(m)}</div></div>
        </article>`).join("")}</div>`;
    document.querySelectorAll("[data-genre]").forEach((b) => b.onclick = () => {
      // Filter from memory — no extra network request.
      activeGenre = b.dataset.genre; renderHome(moviesCache);
    });
}

async function watchPage(id) {
  app.innerHTML = `<p class="muted center">Loading...</p>`;
  try {
    const { movie: m } = await api(`/api/movies/${id}`);
    document.title = `${m.title} — Movie Library`;
    const player = m.source === "drive" && m.embedUrl
      ? `<iframe src="${esc(m.embedUrl)}" allow="autoplay; fullscreen" allowfullscreen
           referrerpolicy="no-referrer" title="${esc(m.title)}"></iframe>`
      : `<video controls autoplay playsinline preload="metadata"
           ${m.poster ? `poster="${esc(m.poster)}"` : ""} src="${esc(m.streamUrl)}"></video>`;
    if (m.source === "drive") {
      fetch(`/api/movies/${m.id}/view`, { method: "POST" }).catch(() => {});
    }
    app.innerHTML = `
      <p style="margin-top:24px"><a href="#/" style="color:#ffb020;text-decoration:none;font-weight:700">← All movies</a></p>
      <div class="player-wrap">${player}</div>
      <div class="watch-meta"><h1>${esc(m.title)}</h1>
      <p class="muted">${esc(m.year || "")} ${esc(m.genre)} · ${sourceLabel(m)} · 👁 ${m.views}</p>
      <p>${esc(m.description)}</p>
      <p class="muted small">Share this page link — anyone can watch, no login needed.
      ${m.source === "drive"
        ? "This movie plays from Google Drive. If it asks for access, the Drive file is not shared as \u201cAnyone with the link\u201d yet."
        : "Tip: MP4/WebM plays in every browser; MKV may not play on some phones."}</p></div>`;
  } catch (e) { app.innerHTML = `<p class="error center">${esc(e.message)}</p>`; }
}

// ---------- admin ----------
async function adminPage() {
  document.title = "Admin — Movie Library";
  try { await api("/api/admin/me"); } catch { return loginPage(); }
  const [{ movies }, { stats, freeBytes }] = await Promise.all([
    api("/api/movies?fresh=1"), api("/api/admin/stats"),
  ]);
  app.innerHTML = `
  <div class="panel">
    <div class="row" style="justify-content:space-between"><h1>Admin Panel</h1>
      <button class="btn secondary" id="logout">Logout</button></div>
    <div class="stats">
      <div class="stat"><b>${stats.count}</b><span>Movies (${stats.driveCount || 0} from Drive)</span></div>
      <div class="stat"><b>${fmtSize(stats.bytes)}</b><span>of 10 GB free R2 used</span></div>
      <div class="stat"><b>${stats.views}</b><span>Total views</span></div>
    </div>
    <progress value="${stats.bytes}" max="${freeBytes}"></progress>
    <h2>Upload a movie</h2>
    <form id="upload-form">
      <label>Title *</label><input name="title" required maxlength="200">
      <label>Description</label><textarea name="description" rows="3" maxlength="2000"></textarea>
      <div class="row"><div style="flex:1"><label>Year</label><input name="year" type="number" min="1900" max="2100"></div>
      <div style="flex:2"><label>Genre</label><input name="genre" placeholder="Action, Drama..."></div></div>
      <label>Poster image (optional, under 5 MB)</label><input name="poster" type="file" accept="image/*">
      <label>or Poster URL (https)</label><input name="posterUrl" type="url" placeholder="https://...">
      <label>Movie file * (MP4/WebM best for online play)</label>
      <input name="movie" type="file" accept="video/*,.mkv" required>
      <button class="btn" id="upload-btn">Upload movie</button>
      <p id="upload-status" class="muted"></p>
      <progress id="upload-progress" value="0" max="100" hidden></progress>
    </form>
    <h2>Add from Google Drive</h2>
    <form id="drive-form">
      <label>Title *</label><input name="title" required maxlength="200">
      <label>Google Drive share link *</label>
      <input name="driveUrl" required placeholder="https://drive.google.com/file/d/.../view?usp=sharing">
      <p class="muted small">⚠️ Drive-এ movie file-টা <b>Share → General access → Anyone with the link</b>
      করে দিতে হবে, না হলে সবাই watch করতে পারবে না (access চাইবে)। Folder link চলবে না, file-এর link দাও।</p>
      <label>Description</label><textarea name="description" rows="3" maxlength="2000"></textarea>
      <div class="row"><div style="flex:1"><label>Year</label><input name="year" type="number" min="1900" max="2100"></div>
      <div style="flex:2"><label>Genre</label><input name="genre" placeholder="Action, Drama..."></div></div>
      <label>Poster image (optional, under 5 MB)</label><input name="poster" type="file" accept="image/*">
      <label>or Poster URL (https)</label><input name="posterUrl" type="url" placeholder="https://...">
      <button class="btn" id="drive-btn">Add Drive movie</button>
      <p id="drive-status" class="muted"></p>
    </form>
    <h2>Your movies</h2>
    ${movies.length ? `<table><tr><th>Title</th><th>Source</th><th>Size</th><th>Views</th><th></th></tr>
      ${movies.map((m) => `<tr><td><a href="#/watch/${m.id}" style="color:#fff">${esc(m.title)}</a></td>
        <td>${m.source === "drive" ? "Google Drive" : "R2 upload"}</td>
        <td>${fmtSize(m.size)}</td><td>${m.views}</td>
        <td><button class="btn secondary" data-del="${m.id}" data-title="${esc(m.title)}">Delete</button></td></tr>`).join("")}
      </table>` : `<p class="muted">No movies uploaded yet.</p>`}
  </div>`;

  document.getElementById("logout").onclick = async () => {
    await api("/api/admin/logout", { method: "POST" }); location.hash = "#/";
  };
  document.querySelectorAll("[data-del]").forEach((btn) => btn.onclick = async () => {
    if (!confirm(`Delete "${btn.dataset.title}" permanently?`)) return;
    btn.disabled = true;
    try { await api(`/api/admin/movies/${btn.dataset.del}`, { method: "DELETE" }); adminPage(); }
    catch (e) { alert(e.message); btn.disabled = false; }
  });
  document.getElementById("upload-form").onsubmit = uploadMovie;
  document.getElementById("drive-form").onsubmit = addDriveMovie;
}

function loginPage() {
  app.innerHTML = `<div class="panel" style="max-width:420px">
    <h1>Admin Login</h1>
    <form id="login-form"><label>Password</label>
    <input name="password" type="password" required autocomplete="current-password">
    <button class="btn" style="width:100%">Login</button>
    <p id="login-error" class="error"></p></form></div>`;
  document.getElementById("login-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/admin/login", { method: "POST",
        body: JSON.stringify({ password: new FormData(e.target).get("password") }) });
      adminPage();
    } catch (err) { document.getElementById("login-error").textContent = err.message; }
  };
}

async function uploadPosterIfAny(form) {
  const poster = form.get("poster");
  if (!poster || poster.size === 0) return null;
  const pf = new FormData(); pf.append("poster", poster);
  const res = await fetch("/api/admin/poster", { method: "POST", body: pf });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Poster upload failed");
  return data.posterKey;
}

async function addDriveMovie(e) {
  e.preventDefault();
  const form = new FormData(e.target);
  const status = document.getElementById("drive-status");
  const btn = document.getElementById("drive-btn");
  btn.disabled = true;
  try {
    status.textContent = "Adding...";
    const posterKey = await uploadPosterIfAny(form);
    const done = await api("/api/admin/movies/drive", { method: "POST", body: JSON.stringify({
      title: form.get("title"), driveUrl: form.get("driveUrl"),
      description: form.get("description"), year: form.get("year") || null,
      genre: form.get("genre"), posterKey, posterUrl: form.get("posterUrl") || null,
    })});
    status.innerHTML = `<span class="ok">✅ Added! </span><a href="#/watch/${done.movie.id}" style="color:#ffb020">Watch / share link</a>
      <span class="muted">— open it once to check the Drive sharing works.</span>`;
    setTimeout(adminPage, 3000);
  } catch (err) {
    status.innerHTML = `<span class="error">${esc(err.message)}</span>`;
    btn.disabled = false;
  }
}

async function uploadMovie(e) {
  e.preventDefault();
  const form = new FormData(e.target);
  const file = form.get("movie");
  const status = document.getElementById("upload-status");
  const bar = document.getElementById("upload-progress");
  const btn = document.getElementById("upload-btn");
  btn.disabled = true; bar.hidden = false; bar.value = 0;
  let uploadId = null;
  try {
    status.textContent = "Uploading poster...";
    const posterKey = await uploadPosterIfAny(form);
    const type = file.type || (file.name.toLowerCase().endsWith(".mkv") ? "video/x-matroska" : "video/mp4");
    const init = await api("/api/admin/uploads", { method: "POST", body: JSON.stringify({
      title: form.get("title"), description: form.get("description"),
      year: form.get("year") || null, genre: form.get("genre"),
      posterKey, posterUrl: form.get("posterUrl") || null,
      fileName: file.name, contentType: type, size: file.size,
    })});
    uploadId = init.uploadId;
    const totalParts = Math.max(1, Math.ceil(file.size / CHUNK));
    const parts = [];
    for (let i = 0; i < totalParts; i++) {
      const chunk = file.slice(i * CHUNK, Math.min(file.size, (i + 1) * CHUNK));
      let lastError;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(`/api/admin/uploads/${uploadId}/parts/${i + 1}`,
            { method: "PUT", body: chunk });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `Chunk ${i + 1} failed`);
          parts.push(data); lastError = null; break;
        } catch (err) { lastError = err; await new Promise((r) => setTimeout(r, attempt * 1500)); }
      }
      if (lastError) throw lastError;
      bar.value = Math.round(((i + 1) / totalParts) * 100);
      status.textContent = `Uploading... ${bar.value}% (${fmtSize(Math.min(file.size, (i + 1) * CHUNK))} / ${fmtSize(file.size)}) — keep this tab open`;
    }
    status.textContent = "Finishing upload...";
    const done = await api(`/api/admin/uploads/${uploadId}/complete`,
      { method: "POST", body: JSON.stringify({ parts }) });
    status.innerHTML = `<span class="ok">✅ Uploaded! </span><a href="#/watch/${done.movie.id}" style="color:#ffb020">Watch / share link</a>`;
    setTimeout(adminPage, 2500);
  } catch (err) {
    status.innerHTML = `<span class="error">${esc(err.message)}</span>`;
    if (uploadId) fetch(`/api/admin/uploads/${uploadId}`, { method: "DELETE" }).catch(() => {});
    btn.disabled = false;
  }
}

// ---------- router ----------
function route() {
  const hash = location.hash || "#/";
  document.title = "Movie Library";
  if (location.pathname === "/ratul-superior" || hash.startsWith("#/ratul-superior")) adminPage();
  else if (hash.startsWith("#/watch/")) watchPage(hash.slice("#/watch/".length));
  else homePage();
}
let searchTimer;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  if (location.pathname !== "/ratul-superior" && !location.hash.startsWith("#/ratul-superior") && !location.hash.startsWith("#/watch")) {
    searchTimer = setTimeout(homePage, 300);
  }
});
addEventListener("hashchange", route);
route();
