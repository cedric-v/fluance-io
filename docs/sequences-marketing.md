# Séquences marketing Fluance

Date de référence : 2026-12-08 · Remplace la logique inline de `sendNewContentEmails`
(ancienne section « emails marketing pour les prospects »). Audit d'origine :
`docs/analyses/AUDIT_FUNNELS_BLOGS_SEQUENCES.md`.

## Vue d'ensemble

```
Mailjet (liste unique, propriétés)          Firestore
        │                                     contentEmailsSent  (journal d'envois, idempotence)
        ▼                                     newsletterConfirmations (preuve DOI)
 listAllMailjetContacts()  ← paginé           marketingUnsubscribes*  (désinscriptions)
        │
        ▼
 runProspectSequences()    ← functions/services/marketingSequences.js
        │   resolveSequence → pickDueStep → rendu (marketingContent.js + marketing-message.mjml)
        ▼
 sendMailjetEmail()  (List-Unsubscribe one-click, pied de page légal, UTM sur chaque lien)

 users (Firestore) ──► runClientOffers()   ← boucle d'offres clients
```

Tout est exécuté par `sendNewContentEmails` (cron quotidien 08:00 Europe/Paris). Fichiers :

| Fichier | Rôle |
|---|---|
| `functions/services/mailjetContacts.js` | Listing **paginé** des contacts + propriétés (2 appels groupés) |
| `functions/services/marketingSequences.js` | Définition des séquences, choix de l'étape, offres clients, exécution |
| `functions/services/marketingContent.js` | Textes des emails, UTM (`withUtm`), contenus des offres |
| `src/emails/marketing-message.mjml` | Gabarit unique (préheader, 1 CTA, pied de page légal) |
| `functions/test/marketingSequences.test.js` | Tests (rattrapage, DOI à paliers, offres, pagination) |
| `scripts/marketing-sequences-dry-run.js` | Simulation en lecture seule sur la vraie liste |

## Ce qui a été corrigé (audit du 2026-12-08)

1. **Listing Mailjet limité à 10 contacts.** `GET /v3/REST/contact` sans `Limit` renvoie 10 contacts
   par défaut ; les trois boucles prospects (séquence, promotions saisonnières, réseaux sociaux) n'en
   traitaient donc que 10. Remplacé par un listing paginé (`Limit=1000`) + propriétés en masse.
2. **CTA cassée.** Les emails 5 jours pointaient vers `https://fluance.io/#5jours` (aucun élément
   `#5jours` sur la page d'accueil). Ils pointent maintenant vers
   `/cours-en-ligne/5jours/inscription/` (ou le lien signé « jour 1 en un clic », voir plus bas).
3. **Emails perdus.** Les envois se faisaient sur égalité exacte (`jour === 8`) : un jour férié, une
   panne du cron ou un plafond d'envoi faisait perdre l'email définitivement. Désormais **rattrapage
   borné** (6 jours), un email au plus par contact et par exécution, 2 jours minimum entre deux envois.
4. **Pas de contrôle de consentement.** Voir « Double opt-in optionnel » ci-dessous.
5. **Leads des blogs sans séquence.** Séquence dédiée par blog (`blog`), voir plus bas.
6. **Allégations santé retirées** (Alzheimer, cancer du sein, « 5 millions de morts »,
   « +147 % de risque cardiovasculaire », « 40 % de symptômes dépressifs ») : aucune source n'était
   citée dans les emails ; elles exposaient à un risque juridique (publicité à visée thérapeutique,
   concurrence déloyale) et à un risque de crédibilité. Les nouveaux textes ne contiennent que des
   faits vérifiables sur le site (durées, formats, offres) ou du vécu à la première personne.
   Si vous souhaitez réintroduire un chiffre, citez la source (OMS, revue) dans l'email et ajoutez-la ici.
7. **UTM partout** : `utm_source=fluance&utm_medium=email&utm_campaign=<séquence>&utm_content=<étape>`
   sur chaque lien (voir `withUtm`). L'endpoint `reengage5jours` transmet ces UTM jusqu'à la page.
8. **Emails inline sans accents** (« approche complète ») : remplacés par le gabarit MJML.

## Double opt-in optionnel (décision du 2026-12-08)

**Est-ce une bonne pratique acceptable fin 2026 ? Oui, sous conditions.** À ma connaissance (à faire valider
par votre conseil si vous diffusez hors Suisse) :

- **Suisse** (Instants Zen Sàrl) : la LCD (art. 3 al. 1 let. o) exige un consentement préalable pour la
  publicité de masse par e-mail, l'identification de l'expéditeur et un lien de désinscription simple. Le
  double opt-in **n'est pas obligatoire** ; il sert de preuve.
- **UE / France / Belgique** : le RGPD exige un consentement prouvable. Le double opt-in n'est pas imposé
  (sauf pratique contentieuse allemande), mais la charge de la preuve vous incombe.
- **Délivrabilité** : Gmail, Yahoo et Microsoft sanctionnent les expéditeurs dont le taux de plaintes
  dépasse ~0,3 % et exigent SPF/DKIM/DMARC et la désinscription en un clic. Un opt-in simple sans
  vérification attire fautes de frappe et pièges à spam : d'où un **compromis à paliers**.

**Politique appliquée :**

| Source | Confirmation (DOI) | Effet sur la séquence |
|---|---|---|
| Opt-in direct fluance.io (2 pratiques, 5 jours) | **Optionnelle** | Les 3 premiers emails (invitation, rappel, 1er email 21 jours) partent dès le consentement. La suite (`needsConfirmation: true`) exige une adresse confirmée. |
| Leads des blogs (formulaires tiers) | **Obligatoire** (inchangé) | Toute la séquence exige la confirmation (la ressource n'est livrée qu'après le DOI). |
| Contact déjà client | n/a | Sort des séquences prospects, entre dans la boucle d'offres. |

- La confirmation est lue dans la propriété Mailjet `statut_double_optin = confirme`. À défaut, le moteur
  cherche un jeton confirmé dans `newsletterConfirmations` et **rétro-marque** le contact dans Mailjet
  (les confirmations historiques de « 2 pratiques » / « 5 jours » n'avaient jamais posé cette propriété).
- `confirmNewsletterOptIn` pose désormais `statut_double_optin`, `statut_consentement` et
  `date_double_optin` pour **tous** les opt-ins. À l'opt-in direct, `statut_consentement` et
  `date_consentement` sont enregistrés (preuve de consentement).
- Les relances DOI (J+1, J+5, `sendOptInReminders`) continuent : un contact non confirmé reçoit donc
  des rappels, puis la séquence se met en pause sur les étapes exigeant la confirmation.
- Désinscription : respectée à chaque envoi (`createMarketingUnsubscribeContext` renvoie `null`).

Pour exiger la confirmation dès le premier email, passer `needsConfirmation: true` sur les trois premières
étapes de `two_practices` / `five_days` ; pour la rendre optionnelle aussi sur les blogs, il faudra livrer la
ressource avant le DOI (changement de `blogLeadHub.js`, non fait : voir « Pistes suivantes »).

## Séquences

Jour = jours après l'ancre (0 = jour de l'ancre). `[DOI]` = adresse confirmée requise.

### `two_practices` (ancre : `date_optin`)

| Jour | Étape | Contenu |
|---|---|---|
| 2 | `five_days_invite` | Invitation aux 5 jours offerts |
| 9 | `five_days_reminder` | « Cinq minutes pour vous, quand ce sera le bon moment » |
| 12 | `challenge21_intro` | Défi 21 jours |
| 19 [DOI] | `challenge21_how` | Questions pratiques (durée, matériel, jour manqué) |
| 26 [DOI] | `challenge21_last` | Dernière invitation 21 jours |
| 34 [DOI] | `unlimited_intro` | Fluance Illimité (14 jours offerts) |
| 48 [DOI] | `unlimited_last` | Rappel doux |
| 62 [DOI] | `community` | Groupes Telegram / Facebook, YouTube, Instagram |

### `free_account` (ancre : `date_optin`, comptes gratuits « Ma pratique »)

Prioritaire sur `two_practices` et `blog`, après `five_days`.

| Jour | Étape | Contenu |
|---|---|---|
| 1 | `first_practice` | Première pratique du jour (lien vers Ma pratique) |
| 4 | `routine` | Favoris et rappels de pratique |
| 10 [DOI] | `upgrade_intro` | Fluance Illimité, 14 jours offerts (carte demandée, rien prélevé pendant l'essai) |
| 24 [DOI] | `upgrade_last` | Dernier mot, défi 21 jours inclus dans l'abonnement |

L'adresse est vérifiée à la création du compte (email de confirmation) ; sans confirmation, seules les deux
premières étapes (activation) partent.

### `five_days` (ancre : `serie_5jours_debut`, prioritaire sur `two_practices`)

Jours 5, 12, 19 [DOI], 26 [DOI], 40 [DOI], 54 [DOI] : défi 21 jours (après les 5 jours) → questions pratiques
→ dernière invitation → Fluance Illimité ×2 → communauté.

### `blog` (ancre : `date_double_optin`, à défaut `date_optin`)

Toutes les étapes exigent la confirmation.

| Jour | Étape | Contenu |
|---|---|---|
| 0 | `blog_welcome` | Bienvenue + **lien « jour 1 en un clic »** (texte adapté à la thématique du blog) |
| 3 | `blog_value` | Choisir une pratique selon son envie |
| 7 | `blog_five_days` | Rappel 5 jours, jour 1 en un clic |
| 12 | `pro_intro` | **Fluance Pro** (cedricv.com) — uniquement `vie-explosive` et `devperso` |
| 17 | `challenge21_intro` | Défi 21 jours |
| 28 | `challenge21_last` | Dernière invitation |
| 40 | `unlimited_intro` | Fluance Illimité |
| 58 | `community` | Communauté |

Un lead blog qui s'inscrit ensuite aux 5 jours bascule sur la séquence `five_days`.

**Lien « jour 1 en un clic »** : endpoint existant `api.fluance.io/reengage-5jours` (lien signé HMAC). Si
l'adresse est confirmée, il redémarre la série 5 jours et ouvre directement le jour 1 : **plus de second
formulaire**. Sinon il redirige vers le formulaire pré-rempli. Il nécessite le secret
`REENGAGEMENT_SIGNING_SECRET`, désormais déclaré dans `sendNewContentEmails` (si absent, le contenu retombe
sur la page d'inscription).

Les pages cadeau des blogs (`techniquesdemeditation.com`, `vie-explosive`, `devperso.org`) pointent
maintenant vers `/cours-en-ligne/5jours/inscription/` avec UTM (`utm_medium=gift_page`) au lieu de la page
d'accueil ; la reprise en un clic se fait par l'email de bienvenue.

### Reprise après interruption

Si le cron est arrêté, les étapes manquées restent envoyables 6 jours (`CATCH_UP_DAYS`). Au-delà, l'étape
est abandonnée (un email d'invitation envoyé 3 semaines trop tard est pire qu'aucun). Pour relancer des
contacts anciens, utiliser la campagne de ré-engagement (`scripts/send-reengagement-campaign.js`).

Jours exclus : 25, 26, 31 décembre et 1er janvier (`isExcludedDate`) : l'envoi est reporté au lendemain, il
n'est plus perdu.

## Boucle d'offres clients

Pour chaque utilisateur Firestore avec au moins un produit, une offre à la fois, **jamais deux fois**, dans
cet ordre (`OFFERS`) : Défi 21 jours → Fluance Illimité → Fluance Pro (le défi est **sauté** pour un abonné
Illimité, voir ci-dessous). Seules des offres **en ligne** y
figurent (audience internationale) : le cours en présentiel à Granges-Paccot n'est pas proposé dans la boucle,
la localisation des clients n'étant pas connue.

- **Fluance Illimité inclut les pratiques du défi 21 jours** (accès complet, `getProtectedContent`). Le défi
  ajoute le **cadre motivationnel** (emails quotidiens, date de départ, objectif 21 jours). Conséquences :
  un abonné Illimité ne se voit **jamais** proposer le défi à la vente (`impliedBy: ['complet']`) ; l'inverse
  (acheteur du défi → Illimité) reste proposé. Une offre déjà possédée n'est pas reproposée.
- Délai minimal : 14 jours après le dernier achat, 10 jours entre deux offres.
- Pour les acheteurs du 21 jours, « Fluance Illimité » est déjà proposé par le flux post-défi (J+1/4/8,
  `${userId}_21jours_to_complet_day_N`) : compté comme proposé 30 jours après le début du défi.
- Un achat retire l'offre correspondante de la boucle et fait passer à la suivante.
- Journal : `contentEmailsSent/offer_<offre>_<email>` (`type: client_offer`).
- Les emails de service (contenu quotidien du 21 jours, hebdomadaire de Fluance Illimité) **ne comptent
  pas** dans l'écart entre deux offres.

## Lien avec les autres projets

| Projet | Lien |
|---|---|
| `techniquesdemeditation.com` | Leads → séquence `blog` (méditation) → Fluance uniquement |
| `vie-explosive` | Leads → séquence `blog` (élan, confiance, passage à l'action) + invitation Fluance Pro |
| `devperso.org` / developpementpersonnel.org | Leads → séquence `blog` (transformation intérieure) + invitation Fluance Pro |
| `cedric-v` (cedricv.com) | Compte Mailjet **séparé**. Aucune donnée n'est transférée entre les deux : le consentement recueilli sur les blogs vise « les emails de Fluance ». L'offre `pro` (Fluance Pro, RDV Clarté) est donc proposée **depuis Fluance** par un lien vers cedricv.com. La newsletter cedricv.com garde son propre double opt-in. |

Si vous souhaitez inscrire des leads de blogs à la newsletter cedricv.com, il faut un consentement distinct
(case dédiée dans le formulaire du blog ou formulaire cedricv.com en fin de séquence) : un transfert de
contacts ne serait pas couvert par le texte actuel (« emails de Fluance »). Option suggérée : ajouter la
mention « et de Fluance Pro » au texte de consentement des formulaires `vie-explosive` et `devperso`.

## Langue

Les séquences sont rédigées **en français uniquement**. Les contacts dont la propriété `langue` vaut `en`
(inscrits depuis le site anglais) sont ignorés (compteur `skippedLanguage` dans les logs) plutôt que de
recevoir du français. Rédiger les contenus anglais (`CONTENT`/`OFFER_CONTENT` par langue) est la suite
logique pour l'audience internationale.

## Plafond journalier et plan Mailjet

`DEFAULT_DAILY_CAP = 120` emails marketing par exécution (séquences prospects + offres clients). Le plan
Mailjet gratuit limite à 200 emails/jour (transactionnels inclus, campagne de ré-engagement incluse) : ne
pas lancer une vague de ré-engagement le même jour qu'un gros arriéré. Les contacts au-delà du plafond sont
reportés au lendemain dans la fenêtre de rattrapage (compteur `deferredByCap` dans les logs).

## Mise en production

1. **Simuler** : `node scripts/marketing-sequences-dry-run.js` (lecture seule, voir en-tête du script) et
   contrôler les volumes par email (le moteur voit désormais toute la liste, pas 10 contacts).
2. Créer une branche / PR, vérifier la CI (lint + tests des fonctions, `npm run verify:requires`).
3. Déploiement des fonctions par la CI (le hook predeploy recompile les templates MJML).
4. Vérifier les logs du lendemain 08:00 : `contacts Mailjet chargés`, `Séquences prospects : {...}`,
   `Offres clients : {...}`. Toute erreur déclenche l'alerte admin existante.
5. **Mesurer** (GA4 / Mailjet) par `utm_campaign` (`two_practices`, `five_days`, `blog_<site>`,
   `post_21jours`, `client_offers`) et `utm_content` (étape).

## Pistes suivantes (non faites)

- Version anglaise des séquences et des offres (audience internationale).
- Newsletter régulière (mensuelle) pour les contacts ayant terminé les séquences : aujourd'hui l'email
  `community` clôt le parcours.
- Emails quotidiens/de rappel pendant les 5 jours (le contenu est sur le site, pas dans la boîte mail).
- Segmentation par engagement (ouvertures/clics Mailjet) et sunset automatique des inactifs.
- Test A/B des objets (rotation manuelle ou outil Mailjet).
- Témoignages réels dans les emails du défi 21 jours (aucun n'est utilisé tant qu'ils ne sont pas fournis
  avec autorisation).
- DOI optionnel aussi sur les blogs (livrer la ressource avant confirmation) : à arbitrer, le DOI y protège
  contre les inscriptions frauduleuses sur des formulaires tiers.

## Défi 21 jours pour les abonnés Illimité : décision actuelle et évolution possible

**Décision (2026-12) : défi sans cadre.** Les abonnés Illimité accèdent aux pratiques du défi une par une
(« Ma pratique »), sans le cadre quotidien. Le défi n'est pas vendu à un abonné et aucun email d'activation
n'est envoyé.

**Pourquoi pas d'email d'activation aujourd'hui.** Le cadre du défi (un contenu et un email par jour, décompte
qui démarre au premier accès) n'existe que pour les utilisateurs qui possèdent le **produit `21jours`**
(`products[].name === '21jours'`, `started: false`). Un abonné `complet` ne l'a pas : un email « démarrez votre défi
inclus » n'aurait rien à lancer.

**Évolution possible (non implémentée).**
1. **Bouton de réclamation** : un callable authentifié `claimIncludedChallenge` qui, pour un abonné `complet`
   actif, ajoute `{name: '21jours', startDate: null, started: false, source: 'included_in_complet'}` à ses
   produits (sans paiement), puis renvoie vers `/membre/`. Les emails quotidiens existants se déclenchent alors.
2. **Neutraliser les emails de fin de parcours** (`${userId}_21jours_to_complet_day_N`, J+1/4/8) pour les
   utilisateurs déjà abonnés `complet` : ils leur proposeraient un abonnement qu'ils ont déjà.
3. **Email d'activation** (un seul, ~1 mois après l'abonnement, uniquement aux abonnés n'ayant jamais ouvert le
   défi) pointant vers le bouton de réclamation.
4. **Mesurer** avant de généraliser : taux de démarrage du défi par les abonnés et rétention à 60 jours (voir
   l'entonnoir ci-dessous).

## Campagnes ponctuelles

Envois à date fixe (voeux, promotion de saison) : voir `docs/campagnes.md`.

## Suivi de l'entonnoir (digest mensuel)

Le digest mensuel (`sendBlogLeadsMonthlyDigest`, le 1er du mois à 08:00, aucune tâche planifiée en plus) contient
une section **« Entonnoir marketing (30 derniers jours) »** :

1. **Étapes de conversion** : inscriptions → adresse confirmée (% de l'étape précédente) → emails de séquence
   envoyés → achats issus d'un email (% des confirmations) → achats au total.
2. **Par source d'inscription** : 2 pratiques, 5 jours, compte gratuit, blogs (inscriptions, confirmées, taux).
3. **Emails envoyés** par séquence / étape et offres clients.
4. **Achats** par campagne → produit (montant en CHF), avec « (direct / sans campagne) » pour le reste.

**Données.**
- `newsletterConfirmations` (inscriptions, confirmées), `contentEmailsSent` (envois) : déjà existantes.
- `funnel_purchases` : un document par achat en ligne, écrit par le webhook Stripe (`checkout.session.completed`,
  idempotent sur l'id de session, rétention 400 jours). Les réservations de cours et pass n'y figurent pas.
- **Attribution** : `base.njk` mémorise les paramètres `utm_*` de la visite (`sessionStorage`, durée de la session) ;
  `payment.js` les envoie à `createStripeCheckoutSession`, qui les valide (`sanitizeAttribution`) puis les inscrit
  dans les métadonnées Stripe de la session, de l'abonnement et du paiement. C'est un modèle « dernière campagne
  de la session » : un achat fait plus tard, sans repasser par un lien UTM, apparaît comme « direct ».
- Coût : lectures Firestore bornées à la fenêtre de 30 jours, une fois par mois.

**Lecture prudente.** Avec un faible volume, les pourcentages bougent beaucoup d'un mois à l'autre : regarder les
tendances sur plusieurs mois. Les achats d'avant le déploiement n'ont pas d'attribution.

**Évolution possible (non implémentée) : tableau de bord visuel.** Si le volume le justifie : exporter les mêmes
agrégats (`buildFunnel`) vers une collection `funnel_snapshots` mensuelle et les afficher dans un tableau de bord
(graphiques par étape et par séquence, évolution mensuelle), ou lier les paramètres UTM à GA4 / Looker Studio
(événement `purchase` avec `campaign`). Le code d'agrégation (`functions/services/funnelReport.js`) est
indépendant de l'affichage et réutilisable.

## Fréquence partagée depuis le 19 décembre 2026

Tous les parcours utilisant le contexte de désinscription réservent leur créneau dans
`marketingCadence` par transaction Firestore, sous une empreinte de l’adresse normalisée.
Les rappels de confirmation partagent ce délai. La confirmation initiale, les accès,
les réservations et le bonus du jour 22 restent indépendants.

Le délai est de 48 heures entre sollicitations et sept jours entre invitations à la même
offre. Le message de J+4 après le défi propose une pratique sans offre. La réservation
reste acquise si l’envoi échoue, pour éviter une double sollicitation après une erreur
réseau. Le compteur commence à la mise en service. Les fenêtres de rattrapage restent
bornées et un message ponctuel peut être omis. Le champ historique `unsubscribed` des
statistiques comprend aussi les exclusions dues à la fréquence et aux contrôles indisponibles.
