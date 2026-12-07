# TODO

Points restant à traiter (hors code), issus de l'audit SEO du 2026-12-06.
Le rapport complet est dans `fluance.io-audit/` (ignoré par git, voir `.gitignore`).

## 1. Rediriger `/` vers `/fr/` (301)

**Pourquoi.** `/` est aujourd'hui une page `noindex` qui redirige en JavaScript
(`src/index.njk`, `redirectTo: /fr/`). C'est l'URL la plus liée du site (≈ 40 liens
internes) et son signal contredit son canonical. Le comportement visiteur ne change
pas : la redirection est déjà inconditionnelle, sans détection de langue.

**Comment (sans déploiement).** Tableau de bord Cloudflare, zone `fluance.io`,
Rules, Redirect Rules, nouvelle règle :
- condition : URI Path égal à `/` ;
- action : Static redirect vers `https://fluance.io/fr/`, code 301, query string conservée.

**Alternative dans le dépôt.** Modifier `scripts/generate-cf-config.mjs` pour émettre
`/ /fr/ 301` dans `_redirects`. Ne pas ajouter `/` dans `src/_data/redirectRules.json` :
`src/redirects.njk` générerait `//index.html`, qui entre en collision avec `src/index.njk`.

**À faire en même temps.** Les règles `/5jours` et `/pro/mois-clarte/presentation`
(`redirectRules.json`) pointent vers `/` : elles feraient deux sauts. Les faire pointer
directement vers `/fr/`.

**Vérifier.** `curl -I https://fluance.io/` renvoie `301` avec `location: /fr/`.
Puis un nouveau crawl ne doit plus signaler `/` comme `noindex`.

## 2. Neutraliser la copie du site sur `fluance-protected-content.firebaseapp.com`

**Pourquoi.** Ce domaine sert une copie complète du site (HTTP 200, canonical vers
fluance.io) et a été renvoyé par une recherche à la place de fluance.io pour la requête
de marque. Il est donc indexé.

**⚠ Ne pas désactiver le Hosting de ce site.** C'est aussi le domaine
d'authentification Firebase (`FIREBASE_AUTH_DOMAIN`, présent dans la CSP de
`src/_includes/base.njk`). Firebase Hosting y sert `/__/auth/*`, utilisé par les liens
de connexion par e-mail et la réinitialisation du mot de passe. Le désactiver casserait
la connexion des membres.

**Contexte.** Aucun workflow ne déploie sur ce site par défaut : `.firebaserc` ne cible
que le site `fluance-api` (cible `api`). La copie vient probablement d'un ancien
`firebase deploy --only hosting`.

**Comment.**
1. Console Firebase, Hosting : confirmer les deux sites, `fluance-protected-content`
   (par défaut) et `fluance-api`.
2. Remplacer le contenu du site par défaut par un site minimal qui redirige vers
   `https://fluance.io`, en excluant `/__/`. Piste de configuration (syntaxe **non testée**) :
   ```json
   {
     "hosting": {
       "site": "fluance-protected-content",
       "public": "redirect-site",
       "redirects": [
         { "source": "/:path((?!__/).*)", "destination": "https://fluance.io/:path", "type": 301 }
       ]
     }
   }
   ```
   À garder dans un fichier de configuration séparé, sans toucher au `firebase.json`
   actuel (cible `api`, `public: _site`).
3. Déployer uniquement ce site, puis **tester** : connexion par lien e-mail, réinitialisation
   du mot de passe, connexion par popup si utilisée.
4. Dans Google Search Console, ajouter `fluance-protected-content.firebaseapp.com` comme
   propriété et demander la suppression des URL déjà indexées.

**Vérifier.** `curl -I https://fluance-protected-content.firebaseapp.com/` renvoie `301`
vers fluance.io, `/__/auth/handler` répond toujours, et une recherche de la marque ne
renvoie plus ce domaine après réindexation.

## 3. Désactiver l'obfuscation d'e-mails de Cloudflare

Le crawl trouve `/cdn-cgi/l/email-protection` en 404, lié depuis les deux versions de
la page 21 jours. Cloudflare, Scrape Shield, Email Address Obfuscation : désactiver,
ou utiliser un `mailto:` en clair.

## Rappel : fait dans le code (non commité à la date de cette note)

hreflang des pages `ma-pratique` / `my-practice` et des pages de redirection, bannière
cookies compacte sur mobile, `preload=false` sur la vidéo de la page 21 jours, JSON-LD
(`@id` d'organisation, logo, adresse du lieu, téléphone `+41766738311`,
`priceValidUntil` retirés).
