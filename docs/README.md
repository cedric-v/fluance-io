# Documentation fluance.io

| Dossier | Contenu |
|---|---|
| `configuration/` | Installation et configuration (Stripe, Firebase, Mailjet, Google, webhooks, variables) |
| `fonctionnel/` | Fonctionnement métier (réservations, abonnements, codes partenaires, notifications) |
| `debug/` | Diagnostic et résolution d'incidents |
| `migration/` | Plans et notes de migration |
| `analyses/` | Audits, analyses et rapports |

Les documents transverses (architecture des leads, runbook, coûts, SEO…) sont directement dans `docs/`.

Les scripts d'administration ponctuels sont dans `scripts/admin/` (à lancer depuis la racine du projet,
par ex. `node scripts/admin/check-payment.js`). Les clés de compte de service restent à la racine (ignorées par git).

Séquences d'emails marketing (prospects, leads des blogs, offres clients) : `sequences-marketing.md`.
