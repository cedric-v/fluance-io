# Incident : callables du checkout supprimés du code (2026-12-01 → 2026-12-08)

## Résumé

Le commit `04767a5` (« remove unused PayPal webhook », 2026-12-01) devait retirer `webhookPayPal`. Il a aussi
supprimé de `functions/index.js` **`createStripeCheckoutSession`** et **`validatePartnerCode`**, alors que
**tous les boutons d'achat** du site (défi 21 jours, Fluance Illimité, RDV Clarté, passes…) appellent la première
(`src/assets/js/payment.njk` → `httpsCallable('createStripeCheckoutSession')`).

**Aucune panne visible** pendant 7 jours : le déploiement CI se fait par lots avec `--only <fonctions>` (jamais
`--force`), donc Firebase n'a **pas supprimé** les fonctions retirées du code. L'ancienne version est restée
servie, orpheline. La CI était verte, les tests aussi (aucun ne couvrait ces fonctions).

Détecté le 2026-12-08 lors d'une revue de la page de vente (`ensureStripePrice` apparaissait « importé mais
jamais utilisé » dans les avertissements ESLint, alors que son seul usage était la fonction disparue).

## Risque évité

Le prochain déploiement avec nettoyage des fonctions retirées (`firebase deploy --force`, suppression manuelle,
nouveau projet, restauration depuis le dépôt) aurait supprimé le checkout : **plus aucun achat possible**, sans
qu'aucun test ne le signale.

## Comment le vérifier (sonde sans effet de bord)

```bash
# Une fonction callable existante répond 400 (données invalides) ; une inexistante répond 404.
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H 'Content-Type: application/json' \
  -d '{"data":{}}' https://europe-west1-fluance-protected-content.cloudfunctions.net/createStripeCheckoutSession
```

## Correction et garde-fou

- Code restauré à l'identique depuis `04767a5^` (PR #195).
- `functions/test/frontendCallables.test.js` (exécuté par la CI `functions`, check requis) échoue si :
  - une fonction appelée par le site via `httpsCallable('nom')` n'a plus de `exports.nom =` ;
  - une fonction appelée en direct via `cloudfunctions.net/nom` n'existe plus dans le code ;
  - `createStripeCheckoutSession` ou `validatePartnerCode` ne sont plus exportées.
  Vérifié : le test échoue sur la version sans la restauration.

## Règles à suivre quand on supprime du code serveur

1. **Chercher les appelants avant de supprimer** : `git grep -n "nomDeLaFonction"` dans `src/`, `scripts/`,
   `cloudflare/` et dans les blogs liés (`techniquesdemeditation.com`, `vie-explosive`, `devperso.org`).
2. **Lire le diff d'une suppression par blocs** : un « remove X » de plusieurs centaines de lignes doit lister
   chaque `exports.*` retiré dans le message de commit.
3. **Un avertissement ESLint nouveau « défini mais jamais utilisé » après une suppression est un signal** :
   un import devenu inutile indique qu'un consommateur a disparu.
4. **Ne pas compter sur le déploiement pour détecter la suppression** : le déploiement par lots n'efface pas
   les fonctions orphelines ; elles masquent le problème jusqu'à un nettoyage.
5. Pour supprimer vraiment une fonction en production : la retirer du code **et** la supprimer explicitement
   (`firebase functions:delete <nom> --region europe-west1`) après avoir vérifié qu'aucun appelant ne subsiste.

Voir aussi la bonne pratique transverse dans `cedric-foundation` :
« Supprimer du code serveur sans casser le front — garde-fou des fonctions appelées ».

## Suite : compatibilité Stripe API 2026-11-18 (SDK v23)

Le compte Stripe et le SDK sont en `2026-11-18.endive`. Champs retirés et remplacements utilisés
(helpers dans `functions/services/stripeCompat.js`, test `stripeCompat.test.js`) :

| Ancien | Nouveau |
|---|---|
| `payment_method_types` (Checkout Session, PaymentIntent) | `allowed_payment_method_types` (Checkout) ; `automatic_payment_methods` (PaymentIntent, moyens gérés dans le Dashboard) |
| `invoice.subscription` | `invoice.parent.subscription_details.subscription` |
| `invoice.payment_intent` | `invoice.payments[]` (absent des webhooks par défaut) |
| `subscription.current_period_end` | `subscription.items.data[].current_period_end` |
| `latest_invoice.payment_intent` | `latest_invoice.confirmation_secret.client_secret` |
| `subscriptions.create({coupon})` | `discounts: [{coupon}]` |
| `paymentIntent.charges` | `paymentIntent.latest_charge` |

Avant d'ajouter un appel Stripe : lire le CHANGELOG du SDK (`node_modules/stripe/CHANGELOG.md`, entrées ⚠️).
