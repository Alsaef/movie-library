# 🎬 Movie Library — Cloudflare Workers + R2 + D1

Drive-এর মতো নিজের movie system: তুমি admin panel থেকে movie upload করবা
(Cloudflare **R2** storage-এ থাকবে) **অথবা Google Drive share link দিয়াও
movie add করতে পারবা**, আর link পাইলেই যে কেউ login ছাড়া online watch
করতে পারবে।

- **Public:** movie grid, search, online player (seek/range streaming সহ), share link
- **Admin (`#/admin`):** password login, বড় movie chunked multipart upload (progress সহ),
  **Google Drive link দিয়ে movie add**, poster upload, delete, storage usage (10 GB free-এর কতটা used)
- **Google Drive movie:** R2-র 10 GB বাঁচে, Drive-এর নিজের player-এ play হয়।
  শর্ত একটাই — Drive file-টা share করা থাকতে হবে **"Anyone with the link"** (নিচে দেখো)
- **Tech:** Cloudflare Workers (TypeScript, কোনো backend framework লাগে নাই) +
  R2 bucket + D1 database + plain HTML/CSS/JS frontend (React-এর চেয়ে হালকা, এক Worker-এই সব)
- **Free limit:** R2 free tier = **10 GB storage/month**, তার বেশি হলে প্রতি GB-তে
  মাসে প্রায় $0.015. Movie download/watch (egress) free.

> ⚠️ শুধু নিজের অধিকার আছে এমন video upload/share করো। Public link মানে যে কেউ দেখতে পারবে।
> MP4/WebM সব browser-এ চলে; MKV কিছু phone-এ নাও চলতে পারে।

## Google Drive link দিয়ে movie add করা

যখন ইচ্ছা, R2-তে upload না করে Drive link দিয়াই movie বসাইতে পারবা:

1. Google Drive-এ movie file-টার উপর right-click → **Share**
2. **General access**-এ **"Anyone with the link"** select করো (Viewer) → **Copy link**
   - ⚠️ এইটা না করলে visitor-রা movie দেখতে পারবে না, "Request access" আসবে
3. Site-এর `/#/admin`-এ login করে **"Add from Google Drive"** form-এ
   title + ওই link-টা paste করে **Add Drive movie** চাপো
4. Movie সাথে সাথে library-তে চলে আসবে, সবাই watch করতে পারবে।
   একবার নিজে watch page খুলে check করে নিও sharing ঠিক আছে কিনা।

খেয়াল রাখো:
- **Folder link চলবে না** — movie **file**-এর share link লাগবে
- Drive থেকে file delete করলে বা sharing বন্ধ করলে site-এও movie চলবে না
- Admin panel থেকে Drive movie delete করলে শুধু site থেকে সরে, Drive file থেকে যায়
- একই Drive movie দুইবার add করা যাবে না (system আটকায় দিবে)

## Deploy steps (একবারই)

সব command এই folder থেকে চালাবা। Deploy target: তোমার Foxza Cloudflare account
(`97d694c9924b11efacc52d5974ae7011`) — কিন্তু এটা **সম্পূর্ণ আলাদা নতুন** Worker/R2/D1,
Foxza-র কোনো কিছুতে হাত পড়বে না।

```bash
npm install
npx wrangler login          # Foxza account-টাই select করো

# 1) R2 bucket (প্রথমবার R2 enable করতে dashboard-এ payment method চাইতে পারে,
#    free 10 GB-এর মধ্যে থাকলে charge আসবে না)
npx wrangler r2 bucket create movie-library-movies

# 2) D1 database — output-এর database_id টা wrangler.toml-এ বসাও
npx wrangler d1 create movie-library-db

# 3) Database table বানাও
npm run db:migrate:remote

# 4) Admin password + session secret set করো (chat-এ password পাঠাইও না,
#    এই command চালালে terminal-এই type করতে বলবে)
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET   # লম্বা random লেখা দাও

# 5) Deploy
npm run deploy
```

Deploy শেষে link পাবা, যেমন `https://movie-library.<your-subdomain>.workers.dev`
- সবাইকে এই link দিলেই movie watch করতে পারবে
- তুমি `.../#/admin` -এ গিয়ে password দিয়ে login করে upload করবা

## Local test

```bash
cp .env.example .dev.vars   # ভিতরে local password বসাও
npm install
npm run db:migrate:local
npm run dev                 # http://localhost:8787
npm run typecheck
npm test
```

## Files

| File | কাজ |
|---|---|
| `src/index.ts` | Worker API: public list/stream (range) + Drive embed, admin login, multipart upload, Drive-link add, delete |
| `public/` | Frontend: movie grid, player (R2 video / Drive iframe), admin panel |
| `migrations/0001_init.sql` | D1 tables: `movies`, `uploads` |
| `migrations/0002_drive_source.sql` | `source_type` (`r2`/`drive`) + `drive_file_id` columns |
| `wrangler.toml` | R2 + D1 bindings (database_id বসানো বাকি) |
| `scripts/build-bundle.mjs` | Single-file bundle (assets embedded) for API deploys when wrangler is not logged in |

> ⚠️ `public/app.js` বা `public/style.css` বদলালে `public/index.html`-এ ওদের
> `?v=` number-টা বাড়াইয়া দিও — ওই versioned file browser-এ long-cache হয়।

## Secrets

| Secret | কাজ |
|---|---|
| `ADMIN_PASSWORD` | Admin panel login password (তুমি নিজে ঠিক করবা) |
| `SESSION_SECRET` | Login cookie sign করার random string |

কোনো password code-এ hardcode করা নাই।
