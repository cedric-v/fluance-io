## Fluance.io

Fluance.io is a multilingual (FR/EN) static website built with [Eleventy](https://www.11ty.dev/) and [Tailwind CSS](https://tailwindcss.com/).  
It is designed to be simple to develop locally, deploy on static hosting (Cloudflare Pages, Netlify, etc.), and easy to maintain over time.

---

### Tech stack

- **Eleventy 3** as static site generator
- **Nunjucks** templates
- **Tailwind CSS 4** for styling (CSS-first configuration)
- **Node.js / npm** for tooling

---

### Performance optimizations

The site includes several performance optimizations to ensure fast loading and smooth user experience:

#### Image optimization

- **WebP support with automatic fallback**: Images are automatically served in WebP format when available, with fallback to original formats (JPG/PNG) for compatibility
- **Explicit dimensions**: All images include `width` and `height` attributes to prevent Cumulative Layout Shift (CLS)
- **Lazy loading**: Images below the fold use `loading="lazy"` for faster initial page load
- **Eager loading for LCP**: Hero images and critical images use `loading="eager"` and `fetchpriority="high"` for optimal Largest Contentful Paint (LCP)
- **Responsive positioning**: Hero images use responsive `object-position` (centered on mobile, right-aligned on desktop)

#### Navigation optimization

- **Link prefetching**: Menu links are prefetched on hover (with 100ms delay) to accelerate page transitions
- **Smooth transitions**: CSS transitions reduce visual flicker during navigation
- **Optimized event listeners**: Uses `passive: true` for better scroll performance

#### Font loading

- **Self-hosted**: Playfair Display and Inter (variable) are served from `/assets/fonts` — no request to Google Fonts, so no visitor IP is shared with Google (GDPR/LPD)
- **Preload**: The critical Inter `.woff2` is preloaded for faster rendering
- **Font-display**: `optional` to prevent layout shifts
- **Subset**: latin only, with `unicode-range` so the browser downloads only what it needs

#### CSS and resource loading

- **CSS preload**: Critical CSS is preloaded asynchronously
- **Minification**: Production builds include minified HTML, CSS, and JavaScript
- **Will-change optimization**: Applied only during active transitions to avoid unnecessary layer creation

#### Core Web Vitals

The site is optimized for Google's Core Web Vitals:
- **LCP (Largest Contentful Paint)**: Optimized with eager loading and preloaded self-hosted fonts
- **FID/INP (First Input Delay / Interaction to Next Paint)**: Reduced with passive event listeners and optimized JavaScript
- **CLS (Cumulative Layout Shift)**: Minimized with explicit image dimensions and stable font loading

---

### Prerequisites

- **Node.js** (recommended: latest LTS)
- **npm** (comes with Node)
- A **GitHub** account (for CI/CD)
- A **Cloudflare** account (for hosting the site via Cloudflare Pages)

---

### Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/cedric-v/fluance-io.git
cd fluance-io
npm install
```

---

### Contribution

All changes go through a branch and a pull request — never push directly to
`main`: the branch is protected by 4 required checks (`build`, `smoke-test`,
`Gitleaks`, `functions`) and a direct push bypasses them.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch/commit conventions and
the rules on personal data (GDPR).

---

### Local development

Start the Eleventy dev server and Tailwind watcher:

```bash
npm start
```

This will:

- Run Eleventy in dev mode with live reload at `http://localhost:8080/`
- Build Tailwind CSS from `src/assets/css/styles.css` to `_site/assets/css/styles.css` in watch mode

The main pages are:

- Root (redirects to FR): `http://localhost:8080/`
- French homepage: `http://localhost:8080/fr/`
- English homepage: `http://localhost:8080/en/`

> **📋 Fichier `.env` requis** : le build injecte la configuration Firebase/Stripe depuis
> les variables d'environnement. Pour le développement local, copiez/recréez un fichier
> `.env` à la racine (voir la section *Environment variables*) — les clés web Firebase et
> la clé Stripe publishable sont publiques (déjà embarquées dans le site en production).
>
> ⚠️ **Test du login en local** : le serveur Eleventy écoute sur le port **8080**.
> Si Firebase Auth bloque `localhost` (erreur `requests-from-referer...are-blocked`),
> ajoutez `localhost` dans Firebase Console → Authentication → Settings → Authorized domains.

Stop the dev server with `Ctrl + C`.

---

### Project structure

- `src/` – source content and templates
  - `_includes/` – base layout, header, footer
  - `fr/` – French content (e.g. `index.md`, `a-propos/philosophie.md`)
  - `en/` – English content (e.g. `index.md`)
  - `index.njk` – root index, redirects to `/fr/`
  - `sitemap.njk` – sitemap.xml generator template
  - `robots.txt` – robots.txt file (copied to root)
  - `llms.txt` – LLM-friendly site description (copied to root)
  - `assets/css/styles.css` – Tailwind input CSS
  - `assets/js/firebase-auth.mjs` – module ES d'authentification (Firebase + contenu protégé, chargé en `type="module"`)
  - `assets/js/booking.js`, `assets/js/protected-content.js`, `assets/js/agent-tools.js` – JS statique copié tel quel
- `_site/` – generated static site (ignored by git)
  - `sitemap.xml` – automatically generated sitemap
  - `robots.txt` – copied from src/
  - `llms.txt` – copied from src/
- `eleventy.config.mjs` – Eleventy configuration (i18n, filters, transforms, shortcodes)
- `postcss.config.js` – PostCSS configuration (Tailwind CSS v4 is configured CSS-first in `src/assets/css/styles.css`; there is no `tailwind.config.js`)

---

### Ma pratique Fluance / Fluance Illimité

The **Ma pratique Fluance** feature is an additive practice companion (free tier + **Fluance
Illimité** subscription) that lets a signed-in user pick a present need and start a short
practice, without changing the existing programmes, checkout or member area. See
**[docs/ma-pratique.md](docs/ma-pratique.md)** for the full reference.

- App routes: `/ma-pratique/` (FR), `/en/my-practice/` (EN) — `noindex`, sign-in required.
- Offer landing: `/decouvrir-ma-pratique/` (FR), `/en/discover-my-practice/` (EN) — in the menu,
  **indexable**; the old `/cours-en-ligne/approche-fluance-complete/` is **301-redirected** to it.
- **Free sign-up**: open registration via the public `createFreeAccount` Cloud Function
  (Firebase Auth + `users/{uid}` marked `plan: 'gratuit'` + Mailjet contact with
  `source_optin: inscription_gratuite`), protected by Turnstile + rate limiting. No paid
  product is granted. The first free practice can be played without an account.
- Catalogue: `src/_data/practices.json` (metadata only — it references existing practices, it does
  **not** duplicate any video). A `complet` subscriber gets **full access** (`complet` + `21jours`
  + `sos-dos-cervicales`) via `getProtectedContent` (`includeFullAccess`), which remains the source
  of truth.
- **Pricing**: the landing CTAs trigger `complet` variants `ma_pratique_mensuel` (CHF 14.90/month)
  and `ma_pratique_annuel` (CHF 119/year), auto-provisioned in Stripe on first checkout
  (`functions/services/stripePrices.js`). Existing 30/75 CHF subscriptions are unchanged.
- **Annual bonus**: a question form in `/membre/`, shown only to annual subscribers, sends the
  question to support with a subject prefixed `[Client offre annuelle]` (`sendAnnualQuestion`).
- **Native subscription management** (no Stripe portal): `getSubscriptionStatus` /
  `manageSubscription` — cancel **at period end** (access kept until then), **pause 1/3 months**
  (billing paused, premium access suspended, auto-resume), reactivate/resume, with confirmation
  emails (`annulation-abonnement`, `pause-abonnement`).
- **Web Push notifications** (`savePushSubscription`/`removePushSubscription` + SW `push`
  handlers, VAPID). Sent alongside email reminders by `sendPracticeReminders`. iOS requires the
  app to be installed. Setup: `scripts/generate-vapid-keys.mjs` → `WEBPUSH_PUBLIC_KEY` (env +
  GitHub secret) + `WEBPUSH_PRIVATE_KEY` (Firebase secret).
- Logic: `src/assets/js/practice-companion.mjs` · PWA: `src/sw.njk` + `src/ma-pratique.webmanifest`
  (install prompt Android + iOS hint, app-shell cache only — never the videos). Manifests declare
  separate `any` + `maskable` icons (`scripts/generate-maskable-icons.py`).
- Tracking (server-only writes): `logPractice`, `toggleFavorite`, `setNotificationOptIn`,
  `getPracticeStats`. History in `users/{uid}/practiceLog`, favourites in `users/{uid}.favorites`
  (see `firestore.rules`).
- Reminders (daily 9am Europe/Paris, explicit opt-in, max 1/week): **emails** via
  `sendPracticeReminders` + `unsubscribePracticeReminders` (tokenized one-click, disables
  reminders only — never the global Mailjet list), and/or **Web Push** when the device is
  subscribed. Email opt-in is configurable from the member area (`/membre/`) and the mini-app
  (“Mon suivi”) via `getNotificationPrefs` / `setNotificationOptIn`.
- Analytics events pushed to `dataLayer` (consent-gated): `companion_opened`, `need_selected`,
  `recommendation_displayed`, `practice_started`, `practice_completed`, `practice_favorited`,
  `practice_unfavorited`, `free_account_created`.
- The Défi 21 jours countdown is **not** started by the companion (`startProgression: false`).
- Dependency added: `web-push` (functions). Additive Firestore fields/subcollections only
  (`users/{uid}.favorites`, `notificationOptIn`, `practiceLog/`, `pushSubscriptions/`),
  server-side rules.

---

### Authentication / passkeys (future option)

Member auth currently uses **email/password** and **magic-link email** only. The former
third-party Firebase WebAuthn extension was removed on 2026-09-30, and Firebase Auth still
has no native passkey support. A future implementation path — **SimpleWebAuthn + Firebase
custom tokens** (plus the “wait for native Firebase Auth” option) — is documented **for
reference only** in **[docs/passkeys.md](docs/passkeys.md)**. Nothing is implemented.

---

### Available npm scripts

From `package.json`:

- **`npm start`**

  Runs both dev servers:

  ```bash
  npm-run-all --parallel dev:*
  ```

- **`npm run dev:11ty`**

  Eleventy dev server with live reload:

  ```bash
  cross-env ELEVENTY_ENV=dev eleventy --serve
  ```

- **`npm run dev:css`**

  Tailwind CSS in watch mode (via PostCSS, unminified):

  ```bash
  mkdir -p _site/assets/css && npx postcss ./src/assets/css/styles.css -o ./_site/assets/css/styles.css --watch
  ```

- **`npm run build`**

  Production build for deployment:

  ```bash
  cross-env ELEVENTY_ENV=prod npm-run-all build:css build:11ty build:js build:cf
  ```

- **`npm run validate`** (exécuté automatiquement avant chaque `npm run build`)

  Valide le frontmatter de toutes les pages (champs requis, locale fr/en, permalinks uniques,
  robots, ogImage, layout…) :

  ```bash
  node scripts/validate-frontmatter.mjs
  ```

- **`npm run verify:requires`**

  Checks that every relative `require()` / `import` under `functions/` resolves to an
  existing file. It catches partial commits that delete a module while another file still
  imports it — the CI would otherwise pass (lint + tests) and the **deployment** would fail
  during code analysis with `MODULE_NOT_FOUND` (this happened on 2 Nov 2026 with
  `bexioService`). Requires no installed dependency and runs in CI before `npm ci`:

  ```bash
  node scripts/check-function-requires.mjs
  ```

- **`npm run build:11ty`**

  ```bash
  eleventy
  ```

- **`npm run build:css`**

  Builds and minifies Tailwind CSS. `NODE_ENV=production` enables the built-in
  Lightning CSS optimization of `@tailwindcss/postcss` (minification + browser
  prefixes), so no separate minifier or autoprefixer is needed:

  ```bash
  cross-env NODE_ENV=production npx postcss ./src/assets/css/styles.css -o ./_site/assets/css/styles.css
  ```

- **`npm run build:js`**

  Minifies the static booking script with Terser:

  ```bash
  terser src/assets/js/booking.js -c -m --ecma 2020 -o _site/assets/js/booking.js
  ```

- **`npm run build:email-templates`**

  Builds the MJML email templates:

  ```bash
  node scripts/build-email-templates.js
  ```

- **`npm run build:cf`**

  Generates `_redirects` and `_headers` files for Cloudflare Pages:

  ```bash
  node scripts/generate-cf-config.mjs
  ```

---

### Building for production

Generate a production build (minified HTML, CSS, JS):

```bash
npm run build
```

Output:

- Static files are written to the `_site/` directory.
- This folder can be served by any static hosting provider (Cloudflare Pages, Netlify, S3, etc.).

---

### Deployment

The project is deployed to **Cloudflare Pages** via GitHub Actions.

Important deployment notes:

- The production website is served by Cloudflare Pages, not Firebase Hosting.
- Firebase Hosting rewrites and response headers defined in `firebase.json` do not apply to the public static site on Cloudflare Pages. Instead, Cloudflare-native `_redirects` and `_headers` files are generated during the build (see `scripts/generate-cf-config.mjs`).
- Cloud Functions remain deployed independently with Firebase and are called directly from the browser via the Firebase SDK.
- The `/.well-known/*` resources are published on the live site with proper response headers (Content-Type, CORS) configured via `_headers`.
- Hidden files (`.well-known/`, etc.) are included in the build output and deployed to Cloudflare Pages.
- The public API façade and agent discovery endpoints are served by a separate Cloudflare Worker in `cloudflare/api-proxy/`. It owns `fluance.io/api/*` and `fluance.io/.well-known/*`, and proxies API calls to the Firebase HTTP Functions; the static site remains on Pages.

#### Cloudflare Pages (via GitHub Actions)

Automatically build, smoke-test, and deploy the site on each push to `main` using GitHub Actions.

1. Create a Cloudflare Pages project (dashboard → Pages → Create a project → Connect to Git).
2. In your repo, add the following GitHub secrets:
   - `CF_API_TOKEN` — Cloudflare API token with Pages:Edit permission
   - `CF_ACCOUNT_ID` — Your Cloudflare account ID (dashboard homepage, right column)
3. No build command is needed in the Cloudflare dashboard — the build is handled entirely by GitHub Actions.
4. Push to `main` — the workflow will:
   - Install dependencies
   - Run `npm run build` (Eleventy + Tailwind + `_redirects`/`_headers` generation)
   - Run smoke tests (pre-deploy)
   - Deploy `_site/` to Cloudflare Pages via wrangler-action
   - Run post-deploy accessibility tests

#### API proxy Worker

The API proxy is deliberately deployed separately from the Pages static site because the repository already uses `functions/` for Firebase Cloud Functions.

- Source: `cloudflare/api-proxy/src/` (`index.js` routing, `routes.js` route table, `auth.js`, `mcp.js`, `a2a.js`)
- Configuration: `cloudflare/api-proxy/wrangler.toml`
- Routes: `fluance.io/api/*` and `fluance.io/.well-known/*` (plus `www`)
- Manual deployment workflow: **Deploy API proxy Worker** (`workflow_dispatch`)
- Tests: `npm run test:worker` (Node test runner)
- Contract validation: `npm run validate:api` (routes ↔ OpenAPI ↔ discovery), also run by `prebuild`

The `CF_WORKER_API_TOKEN` used by that workflow must have permission to deploy Workers and manage the matching Workers routes: **Account → Workers Scripts → Edit**, plus **Zone → Workers Routes → Edit** and **Zone → Zone → Read** for `fluance.io`. It is intentionally separate from the Pages-only `CF_API_TOKEN`.

The Worker does not replace the Firebase endpoints: it provides stable same-origin public URLs for agents and browser clients. Dynamic API responses are explicitly marked `Cache-Control: no-store`.

**Authentication.** Public reads (`/api/courses`, `/api/course-status`, `/api/status`, `/api/mcp`, `/api/a2a`) are open. PII and transactional routes (`/api/pass-status`, `/api/bookings`, `/api/send-contact-email`) require an API key with a matching scope, stored in the Worker secret `FLUANCE_API_KEYS` (set with `wrangler secret put`, never committed). Without the secret, those routes return `503`. The key is stripped before proxying and never reaches the Cloud Function.

**Agent endpoints.** `POST /api/mcp` exposes a stateless, read-only MCP server over Streamable HTTP. `POST /api/a2a` answers A2A `message/send` requests, with an agent card at `/.well-known/agent-card.json`. See `src/agent/gpt-action.md` and `src/agent/meta-ai-connector.md` for the GPT Action and Meta AI Connectors paths.

#### Manual or other hosts (Netlify, S3, etc.)

1. Build the site:

   ```bash
   npm run build
   ```

2. Deploy the contents of `_site/` to your static host (e.g. connect Netlify to the repo with build command `npm run build` and publish directory `_site`, etc.).

#### DNS

When deploying to Cloudflare Pages, the custom domain `fluance.io` must be configured:

1. In Cloudflare Pages → your project → Custom domains → Add `fluance.io`.
2. At your domain registrar, replace the nameservers with the Cloudflare nameservers provided during setup.
3. Traffic transitions seamlessly — Cloudflare Pages serves the site once DNS propagates (the GitHub Actions deployment is already done beforehand).

---

### Quality assurance and validation

The project includes automated quality checks to ensure the site works correctly:

#### Automated smoke tests

**Smoke tests** run automatically after each build to validate that critical pages are accessible and render correctly. The testing process includes multiple validation stages:

**Stage 1: Build artifact verification**
- ✅ Verify that critical files are present in the build output (`_site/`)
- ✅ Check for required files: `index.html`, `fr/index.html`, `en/index.html`, `404.html`, `_redirects`, `_headers`
- ✅ Verify artifact statistics (HTML file count, total size)

**Stage 2: Artifact download verification**
- ✅ Verify that the downloaded artifact contains all critical files
- ✅ Check file sizes to ensure files were not corrupted during download
- ✅ Validate artifact integrity

**Stage 3: Local smoke tests**
- ✅ Verify that critical pages return HTTP 200 status
- ✅ Check that pages contain valid HTML content (title and body tags)
- ✅ Verify CSS is accessible and valid
- ✅ Test custom 404 page handling
- ✅ **Block deployment** if any critical page fails

**Stage 4: Deployment**
- ✅ Deploy to Cloudflare Pages via wrangler-action

**Stage 5: Production accessibility tests (post-deploy)**
- ✅ Wait for Cloudflare edge propagation (10 seconds)
- ✅ Test critical pages on production URL (`https://fluance.io`)
- ✅ Verify production site accessibility, HTML validity, and CSS availability
- ⚠️ Note: Some tests may fail during initial propagation (typically 30–60 seconds)

**Pages tested:**
- Homepage (root, FR, EN)
- Contact page
- Login page (`/connexion-membre/`)
- Online course pages (5 days, 21 days)
- Member area (`/membre/`)
- Custom 404 page (`/404.html`)
- 404 error handling (non-existent page)

**When smoke tests run:**
- Automatically after each build on push to `main`
- Before deployment (deployment is blocked if tests fail)
- After deployment (production accessibility tests)

**Viewing test results:**
1. Go to the **Actions** tab in GitHub
2. Click on the latest workflow run
3. View test results in:
   - **"build"** job: Artifact verification
   - **"smoke-test"** job: Local smoke tests
   - **"deploy"** job: Cloudflare Pages deployment
   - **"post-deploy"** job: Production accessibility tests

#### Optional validation reports

The project also includes optional quality checks using **Google Lighthouse** and **W3C HTML Validator**. These reports are **not generated automatically** and can be triggered manually when needed (see [GENERER_RAPPORTS_VALIDATION.md](docs/configuration/GENERER_RAPPORTS_VALIDATION.md) for instructions).

#### Generating validation reports

Validation reports are **not generated automatically** by default. To generate them:

1. Go to **Actions** tab in GitHub
2. Select **"Deploy site to Cloudflare Pages"** workflow
3. Click **"Run workflow"**
4. **Check the box** "Exécuter les rapports Lighthouse et W3C"
5. Click **"Run workflow"**

See [GENERER_RAPPORTS_VALIDATION.md](docs/configuration/GENERER_RAPPORTS_VALIDATION.md) for detailed instructions.

#### Accessing the reports

After running the workflow with validation enabled, reports are uploaded as GitHub Actions artifacts:

1. Go to your repository on GitHub
2. Click on the **"Actions"** tab
3. Click on the latest workflow run **"Deploy site to Cloudflare Pages"**
4. Click on the **"validate"** job
5. Scroll down to the **"Artifacts"** section at the bottom of the page
6. Click on **"validation-reports"** to download the ZIP file
7. Extract the ZIP file to access the reports

**Note:** Artifacts are retained for 30 days. After this period, they are automatically deleted.

#### Report contents

The `validation-reports` artifact contains:

**Google Lighthouse reports:**
- `lighthouse-home.html` - Full Lighthouse report for the homepage (HTML format)
- `lighthouse-fr.html` - Full Lighthouse report for the French homepage (HTML format)
- `lighthouse-en.html` - Full Lighthouse report for the English homepage (HTML format, if available)
- `lighthouse-home.json` - Lighthouse data for the homepage (JSON format)
- `lighthouse-fr.json` - Lighthouse data for the French homepage (JSON format)

**W3C HTML Validation reports:**
- `w3c/` directory containing validation reports for up to 10 HTML pages
  - Each page has both HTML and JSON format reports
  - Files are named based on the page path (e.g., `index.html`, `fr_index.html`, `a-propos_philosophie_index.html`)

**Summary:**
- `summary.md` - Overview of available reports and how to use them

#### Using the reports

**Lighthouse reports:**
- Open the HTML files in your browser for a visual, interactive report
- Lighthouse evaluates:
  - **Performance** - Page load speed and optimization
  - **Accessibility** - WCAG compliance and screen reader support
  - **Best Practices** - Security, modern web standards
  - **SEO** - Search engine optimization
- Use the JSON files for programmatic analysis or integration with CI/CD tools
- Aim for scores above 90 in each category for optimal results

**W3C Validation reports:**
- Open the HTML reports to see detailed validation errors and warnings
- The JSON format is useful for automated parsing and error detection
- Fix any errors (marked in red) and review warnings (marked in yellow)
- Valid HTML ensures better browser compatibility and accessibility

#### Troubleshooting

If you don't see the "Artifacts" section:
- Wait a few seconds after the workflow completes (upload may take time)
- Refresh the page
- Check the "Upload validation reports" step logs to verify the upload succeeded
- Ensure the "validate" job completed (it may show warnings but should still generate reports)

If W3C reports are missing:
- Check the workflow logs for the "Validate HTML with W3C" step
- The reports use the local server URLs, so ensure the server started successfully
- Some validation errors won't prevent report generation

---

### Environment variables

This project uses environment variables for:

- **`ELEVENTY_ENV`**
  - `dev` for local development (`npm start`)
  - `prod` for production builds (`npm run build`)

#### GitHub secrets (required for deployment)

| Secret | Description |
|--------|-------------|
| `CF_API_TOKEN` | Cloudflare API token with Pages:Edit permission |
| `CF_WORKER_API_TOKEN` | Cloudflare API token with Workers Scripts:Edit, Workers Routes:Edit and Zone:Read for the API proxy workflow |
| `CF_ACCOUNT_ID` | Cloudflare account ID |
| `STRIPE_PUBLISHABLE_KEY` | Stripe publishable key for frontend |
| `FIREBASE_API_KEY` | Firebase Web API key |
| `FIREBASE_AUTH_DOMAIN` | Firebase auth domain |
| `FIREBASE_PROJECT_ID` | Firebase project ID |
| `FIREBASE_STORAGE_BUCKET` | Firebase storage bucket |
| `FIREBASE_MESSAGING_SENDER_ID` | Firebase sender ID |
| `FIREBASE_APP_ID` | Firebase app ID |

---

### Maintenance

To keep the project healthy over time:

- **Automatic dependency security monitoring:**

  The project uses **Renovate** to automatically monitor dependencies for security vulnerabilities and version updates.

  - **Security / vulnerability alerts**: OSV-based scanning creates PRs for security updates **at any time** (automerge enabled)
  - **Version updates**: Minor/patch updates are grouped and proposed **every Monday**; major updates are proposed but never automerged
  - **Configuration**: See `renovate.json` for monitoring settings
  - **Lockfile maintenance**: Weekly (before 4am on Monday)
  - **Dashboard**: The Renovate Dependency Dashboard issue lists all pending updates
  - **Pull requests**: Renovate creates PRs automatically with grouped minor/patch updates and labels `dependencies` (plus `security` for vulnerabilities)

  **How to use Renovate PRs:**
  1. Review the PR description and changelog
  2. Test locally if needed: `git checkout <renovate-branch> && npm install && npm --prefix functions test && npm run build`
  3. Merge the PR if everything looks good (minor/patch and security PRs are automerged once CI passes)
  4. Renovate updates `package-lock.json` automatically

  **Manual dependency checks:**

  ```bash
  npm outdated                # root: what is out of date
  npm --prefix functions outdated
  npm update                  # safe minor/patch updates
  npm audit                   # known vulnerabilities (root)
  npm --prefix functions audit
  ```

  > **Security overrides**: transitive vulnerabilities that cannot be fixed
  > upstream yet are pinned in the `overrides` field of `package.json`
  > (root and `functions/`), e.g. `js-yaml`, `protobufjs`, `ws`.

- **Rebuild Tailwind and Eleventy after changes:**

  - For dev: `npm start`
  - For prod: `npm run build`

- **Add new content:**
  - French pages under `src/fr/` (Markdown or Nunjucks).
  - Shared layouts/partials under `src/_includes/`.

- **Internationalization (i18n):**
  - The site supports **French (FR)** and **English (EN)** languages.
  - Basic i18n is configured via `eleventy-plugin-i18n` in `eleventy.config.mjs`.
  - French content is located in `src/fr/`, English content in `src/en/`.
  - Language switching is handled in the header navigation.
  - Each page includes `hreflang` tags for proper SEO and language targeting.
  - You can extend the `translations` object and add new languages as needed.

- **Sitemap:**
  - A `sitemap.xml` is automatically generated during the build process.
  - The sitemap includes all pages (excluding JSON files and 404 pages).
  - Pages are prioritized: homepage (1.0), "À propos" pages (0.8), others (0.6).
  - Multilingual pages include `hreflang` tags for proper language targeting.
  - The sitemap is accessible at `https://fluance.io/sitemap.xml` after deployment.
  - You can submit it to Google Search Console for better indexing.

- **Open Graph (OG) Tags:**
  - Open Graph meta tags are automatically generated for all pages to optimize social media sharing (Facebook, Twitter, LinkedIn, etc.).
  - All OG tags are included in the base template (`src/_includes/base.njk`).
  - **Default description**: If a page doesn't have a `description` in its frontmatter, it uses:
    - **FR**: "Fluance : le mouvement qui éveille et apaise. Libérez votre corps des tensions grâce à une approche simple basée sur le mouvement, le souffle et le jeu."
    - **EN**: "Fluance: the movement that awakens and soothes. Release tension from your body through a simple approach based on movement, breath and play."
  - **Custom OG image**: To use a specific image for social media sharing, add `ogImage` to the page frontmatter:
    ```yaml
    ---
    layout: base.njk
    title: My Page
    description: My page description
    ogImage: assets/img/my-hero-image.jpg
    ---
    ```
  - **Default OG image**: If `ogImage` is not specified, the default image `assets/img/fond-cedric.jpg` (homepage hero image) is used.
  - **OG tags included**:
    - `og:type` - Always set to "website"
    - `og:url` - Canonical URL of the page
    - `og:title` - Page title + "| Fluance"
    - `og:description` - Page description (or default)
    - `og:image` - Full URL to the OG image (1200x630 recommended)
    - `og:image:width` and `og:image:height` - Image dimensions
    - `og:locale` - Language locale (fr_FR or en_US)
    - `og:locale:alternate` - Alternate language version
    - `og:site_name` - "Fluance"
  - **Twitter Card tags** are also included for optimal Twitter sharing:
    - `twitter:card` - Set to "summary_large_image"
    - `twitter:url`, `twitter:title`, `twitter:description`, `twitter:image`
  - **Image URL generation**: The `buildOgImageUrl` filter automatically converts relative image paths to full URLs (`https://fluance.io/...`).
  - **Testing**: Use Facebook's [Sharing Debugger](https://developers.facebook.com/tools/debug/) or Twitter's [Card Validator](https://cards-dev.twitter.com/validator) to preview how your pages appear when shared.

- **Schema.org JSON-LD:**
  - Structured data markup is automatically generated for all pages to improve SEO and enable rich results in search engines.
  - The `schemaOrg` shortcode in `eleventy.config.mjs` generates appropriate schemas based on page type.
  - **Schemas included:**
    - **Organization** (all pages): Information about Fluance / Instants Zen Sàrl, address, contact, social media
    - **WebSite** (all pages): Site information with SearchAction for search functionality
    - **Person** (all pages): Information about Cédric Vonlanthen (founder/instructor)
    - **Service** (homepage only): Description of wellness services and offers
    - **Course** (online course pages): Course information, pricing, descriptions, languages
    - **LocalBusiness** (in-person class pages): Information about classes in Fribourg, address, coordinates, pricing
  - **Multilingual support**: Schemas automatically adapt to page language (FR/EN).
  - **Security**: Email is not included in schemas to prevent spam scraping (phone number is used instead).
  - **Validation**: Test your structured data with Google's [Rich Results Test](https://search.google.com/test/rich-results).
  - Schemas are included in the `<head>` of every page via `src/_includes/base.njk`.

- **llms.txt:**
  - A structured file (`llms.txt`) is available at the root of the site to help Large Language Models (LLMs) better understand and reference the site.
  - **Purpose**: Improves how AI assistants (ChatGPT, Claude, Perplexity, etc.) understand and recommend Fluance in their responses.
  - **Content**: Includes site description, main sections with links, services, pricing, contact information, and approach characteristics.
  - **Location**: The file is located at `src/llms.txt` and is automatically copied to the site root during build.
  - **Access**: Available at `https://fluance.io/llms.txt` after deployment.
  - **Focus**: Content-oriented information for users, without technical implementation details.

- **Static assets:**
  - Add images, icons, etc. under `src/assets/img/`.
  - They are copied to `_site/assets/img/` via `eleventyConfig.addPassthroughCopy`.
  - **WebP optimization**: For better performance, convert images to WebP format and place them alongside the original files (e.g., `image.jpg` and `image.webp`). The `image` shortcode automatically serves WebP when available, with fallback to the original format.
  - **Image shortcode usage**: Use `{% image "assets/img/filename.jpg", "alt text", "classes", "loading", "fetchpriority", "width", "height" %}` in templates. Always provide width and height to prevent layout shifts.

---

### Security and secrets
 
 - **Dependency security**: Automated monitoring via **Renovate** (OSV vulnerability alerts + weekly updates, see [Maintenance](#maintenance) section)
 - **Secrets management**: No API keys or secrets are committed to the repository.
 - **Frontend Environment variables**: The site uses environment variables for Firebase and Stripe configuration. These are loaded from a local `.env` file during development and from **GitHub Repository Secrets** during deployment.
 - **Backend Environment variables**: Firebase Functions use environment variables configured via the Firebase Console (see `CONFIGURATION_VARIABLES_ENV.md`).
 - **Git ignore**: The `.gitignore` file correctly excludes `.env` and other sensitive files.
 - **Security alerts**: Check the **Security** tab in GitHub for active security advisories.
