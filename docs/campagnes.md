# Campagnes ponctuelles d'emailing

Pour un envoi à date fixe (voeux, promotion de saison). Code : `functions/services/campaigns.js`, tests :
`functions/test/campaigns.test.js`. Pour les séquences déclenchées par l'inscription, voir
`docs/sequences-marketing.md`.

## Fonctionnement
- Exécutées par le job quotidien existant `sendNewContentEmails` (8 h, Europe/Paris), **après** les séquences et
  les offres. Aucune tâche planifiée en plus ; les jours sans campagne, retour immédiat (aucune lecture).
- Une campagne a une `date` ; elle reste envoyable `CAMPAIGN_CATCH_UP_DAYS` (4) jours après (plafond, panne du cron).
- **Un envoi par adresse et par campagne** : document `contentEmailsSent/campaign_<id>_<email>`
  (`type: marketing_campaign`). Relancer le job ne renvoie rien.
- **Plafond quotidien TOTAL** de 170 emails marketing (séquences + offres + campagne), car le plan Mailjet gratuit
  limite à 200 emails/jour, transactionnels inclus. Une liste d'environ 500 contacts est donc envoyée sur
  **3 jours** (ex. 31/12, 1/1, 2/1) ; chaque adresse la reçoit une seule fois.
- **Audience** : tous les contacts du compte Mailjet (liste principale 10524140), hors exclus des campagnes,
  désinscrits, anglophones et sans consentement (voir ci-dessous), plus les clients Firestore.
- **Texte des voeux** : valable du 31 décembre au 4 janvier (« 2026 s'achève et 2027 commence »), car l'étalement
  peut le faire arriver après le 1er janvier.
- **Relance** : au moins 4 jours après la promotion reçue par la personne ; si l'envoi de la promotion a été étalé,
  la relance l'est aussi (fenêtre jusqu'au 16 janvier).
- **Pas d'email le même jour qu'un email de séquence ou d'offre** : l'adresse est reprise le lendemain.
  L'inverse n'est pas garanti : une séquence peut partir un ou deux jours après une campagne.
- Désinscription marketing respectée ; contacts anglophones ignorés (contenu en français).
- **Consentement** (double opt-in optionnel, décision du 2026-12-08) : sont servis les contacts confirmés
  (propriété Mailjet ou jeton DOI en base), les clients (achat) et les **inscrits directs sur fluance.io non
  confirmés** (`source_optin` = `2pratiques`, `5joursofferts` ou `inscription_gratuite`). Sont exclus les leads
  des blogs non confirmés et les contacts sans source connue non confirmés. Pour la promotion et la relance,
  c'est plus large que les séquences (dont les étapes Illimité exigent la confirmation) : choix assumé pour cette
  campagne ; le lien de désinscription figure dans chaque email.
- UTM : `utm_campaign` de la campagne, `utm_content` = id de la campagne (suivi : digest mensuel,
  `docs/sequences-marketing.md`).

## Campagne « fin d'année 2026 / début 2027 »
| Id | Date | Public | Contenu | `utm_campaign` |
|---|---|---|---|---|
| `wishes_2026` | 2026-12-31 (jusqu'au 4 janvier selon le plafond) | tous (abonnés Illimité compris) | voeux + invitation à choisir une pratique dans « Ma pratique » (`/ma-pratique/`, la première pratique gratuite est offerte sans compte) | `voeux2026` |
| `newyear_2027` | 2027-01-05 | tous sauf abonnés Illimité (`complet`) | Illimité (14 jours offerts, 14,90 CHF/mois ou 119 CHF/an) + défi 21 jours (19 CHF) sauf si déjà acheté | `newyear2027` |
| `newyear_2027_reminder` | 2027-01-12 | destinataires de la promotion, sans `complet` | rappel doux, même offre | `newyear2027` |

Décisions : **pas de remise** (le paiement n'accepte pas de code promo ; une remise demanderait un coupon Stripe
et un changement dans `createStripeCheckoutSession`) ; la relance part à **tous** les destinataires de la
promotion qui n'ont pas acheté depuis (l'ouverture des emails n'est pas suivie). Les anciens abonnés
(`complet` encore dans leurs produits) sont exclus de la promotion, comme dans la boucle d'offres.

## Ajouter une campagne
1. Écrire le contenu (vouvoiement, un seul appel à l'action, faits vérifiables uniquement, pas de fausse urgence).
2. Ajouter une entrée dans `CAMPAIGNS` (id **unique** : il fonde l'envoi unique), puis un test de contenu.
3. Déployer **avant** la date (le déploiement des fonctions suit la fusion dans `main`).

## Vérifier avant l'envoi
- Aperçu : `node scripts/campaign-preview.js` écrit les 3 emails en HTML dans un dossier temporaire.
- Audience : `MAILJET_API_KEY=… MAILJET_API_SECRET=… node scripts/campaign-audience.js` compte les destinataires
  par campagne (lecture seule, aucun envoi).
- Après : chaque jour où la campagne envoie au moins un email, une alerte admin de niveau info (« Campagne Fluance : N email(s) envoyé(s) le … ») donne les envoyés, les reportés par le plafond et les erreurs ; rien les jours sans envoi. Détail dans les logs `🎄 Campagnes : {...}` du job du jour.
