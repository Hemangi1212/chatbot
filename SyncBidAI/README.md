# SyncBid AI: Conversational Bid-Management Assistant

SyncBid AI brings tenders from **GeM, CPPP and IREPS** into one workspace. Instead of reading 100-page
tender documents, you chat with the bot to **check eligibility, track corrigendums, compare pricing and
draft compliant bid responses**.

**Stack:** Node.js (built-in `http`, no npm packages) · HTML, CSS, JavaScript · Google **Gemini API** · hosted on **Render**

![Home](docs/screenshots/03_eligibility.png)

## Features
- **Portal sync dashboard:** tenders from GeM, CPPP and IREPS with open counts and new corrigendums
- **Chat with streaming answers:** replies appear word by word, formatted with tables and checklists
- **Eligibility check:** your company profile compared with turnover, experience, certificates, OEM and EMD rules
- **Corrigendum tracker:** old value → new value for every change, with a timeline
- **Price comparison:** benchmarks from past orders and a suggested competitive quote range
- **Bid drafting:** covering letter with an enclosure checklist, downloadable as a Word file
- **Upload a tender PDF:** ask questions about the official document (Gemini reads the PDF directly)
- **Quick actions:** one-click Summary, Eligibility, Corrigendums, Pricing, Checklist and Draft
- Dark mode, mobile layout, demo mode (works without an API key)

## Run locally
```bash
# Node.js 18 or newer. There are no packages to install.
cp .env.example .env          # Windows: copy .env.example .env
# open .env and paste your key:  GEMINI_API_KEY=...
npm start                     # → http://localhost:3000
npm test                      # 29 automated tests, no API key needed
```
Get a free Gemini API key at <https://aistudio.google.com/app/apikey>. Without a key the app runs in
**demo mode**: the badge in the header says "Demo mode", and answers come from built-in rules.

## Deploy on Render (free)
1. **Push the code to GitHub.** Create an empty repository on github.com, then in this folder run:
   ```bash
   git init
   git add .
   git commit -m "SyncBid AI"
   git branch -M main
   git remote add origin https://github.com/<your-username>/syncbid-ai.git
   git push -u origin main
   ```
   `.env` is in `.gitignore`, so your API key is **not** uploaded.
2. Sign in at <https://render.com> with your GitHub account.
3. Click **New +** → **Blueprint**, choose the `syncbid-ai` repository, and click **Apply**.
   Render reads `render.yaml`. When it asks for **GEMINI_API_KEY**, paste your key.
   *(Alternative: **New +** → **Web Service** → pick the repo → Build command `npm install`, Start command
   `npm start`, Instance type **Free**, then add the environment variable `GEMINI_API_KEY`.)*
4. Wait until the status says **Live**. Your URL looks like `https://syncbid-ai-xxxx.onrender.com`.
5. Open `https://<your-url>/api/health`. It should show `"mode":"gemini"`.

Note: free Render services sleep after 15 minutes of inactivity. The first visit after that takes about 30–60 seconds to load.

## Project structure
```
server.js            HTTP server, REST API, chat streaming (Server-Sent Events)
lib/gemini.js        Gemini API client: streaming, model auto-discovery
lib/prompts.js       System prompt design, context building, quick-action prompts
lib/tenders.js       Tender store, simulated portal sync, eligibility and pricing engine
lib/demo.js          Rule-based answers for demo mode
data/tenders.json    Sample tenders (fictional organisations) with corrigendums and price benchmarks
public/              index.html, styles.css, app.js (chat UI), markdown.js (safe renderer)
test/smoke.test.js   Automated tests (demo mode + mock Gemini API)
render.yaml          Render deployment blueprint
```

## API
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Status and AI mode |
| GET | `/api/tenders?portal=&q=` | Tender list and last sync |
| GET | `/api/tenders/:id` | Full tender, key dates, pricing |
| POST | `/api/tenders/:id/eligibility` | Rule-based eligibility check for a profile |
| POST | `/api/sync` | Sync the portals (simulated) |
| POST | `/api/upload` | Upload a tender PDF (≤10 MB) |
| POST | `/api/chat` | Chat. Streams `meta`, `delta`, `done` and `error` events |

## Limitations
The portal data is **sample data**. GeM, CPPP and IREPS do not offer public APIs and their sites use CAPTCHAs,
so the "sync" reloads a realistic sample set. AI answers are decision support, not legal advice: always check
against the official tender document.
