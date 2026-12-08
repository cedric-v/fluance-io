#!/usr/bin/env node
/**
 * Compte les destinataires de chaque campagne (lecture seule, aucun envoi).
 *
 * Usage : MAILJET_API_KEY=… MAILJET_API_SECRET=… node scripts/campaign-audience.js
 *
 * Limite : les clients Firestore ne sont pas lus ici (pas d'accès base) ; ils sont
 * ajoutés à l'audience réelle au moment de l'envoi.
 */
const {listAllMailjetContacts} = require('../functions/services/mailjetContacts');
const {CAMPAIGNS, CAMPAIGN_DAILY_TOTAL_LIMIT, buildRecipients} = require('../functions/services/campaigns');

(async () => {
  const apiKey = process.env.MAILJET_API_KEY;
  const apiSecret = process.env.MAILJET_API_SECRET;
  if (!apiKey || !apiSecret) {
    console.error('Définir MAILJET_API_KEY et MAILJET_API_SECRET.');
    process.exit(1);
  }
  const contacts = await listAllMailjetContacts({apiKey, apiSecret});
  const recipients = [...buildRecipients({contacts}).values()];
  const french = recipients.filter((r) => !r.english);
  console.log(`Contacts Mailjet (hors exclus des campagnes) : ${contacts.length}`);
  console.log(`  anglophones ignorés : ${recipients.length - french.length}`);
  const consent = (r) => r.confirmed || r.isClient || r.directConsent;
  console.log(`  confirmés / clients : ${french.filter((r) => r.confirmed || r.isClient).length}`);
  console.log(`  inscrits directs fluance.io non confirmés (servis) : ` +
    `${french.filter((r) => !r.confirmed && !r.isClient && r.directConsent).length}`);
  console.log(`  blogs / source inconnue non confirmés (exclus, sauf confirmation retrouvée en base) : ` +
    `${french.filter((r) => !consent(r)).length}`);
  for (const campaign of CAMPAIGNS) {
    const eligible = french.filter((r) => consent(r) &&
      (campaign.audience === 'all' || !r.owned.has('complet')));
    const days = Math.ceil(eligible.length / CAMPAIGN_DAILY_TOTAL_LIMIT);
    console.log(`${campaign.date} ${campaign.id} : ~${eligible.length} destinataires, ` +
      `environ ${days} jour(s) d'envoi (plafond ${CAMPAIGN_DAILY_TOTAL_LIMIT}/jour)`);
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
