#!/usr/bin/env node
/**
 * Aperçu des emails de la campagne de fin d'année : écrit un fichier HTML par email
 * (aucun envoi, aucune connexion Firebase).
 *
 * Usage : node scripts/campaign-preview.js [dossier-de-sortie]
 */
const fs = require('fs');
const path = require('path');
const {loadEmailTemplate} = require('../functions/services/emailTemplates');
const {renderMessage} = require('../functions/services/marketingSequences');
const {CAMPAIGNS} = require('../functions/services/campaigns');

const out = path.resolve(process.argv[2] || path.join(require('os').tmpdir(), 'campaign-preview'));
fs.mkdirSync(out, {recursive: true});

const variants = [['prospect', false], ['avec-defi', true]];
for (const campaign of CAMPAIGNS) {
  for (const [label, hasChallenge] of variants) {
    if (campaign.id === 'wishes_2026' && hasChallenge) continue;
    const content = campaign.content({firstName: 'Camille', hasChallenge});
    const message = renderMessage(content, {
      campaign: campaign.utmCampaign,
      contentId: campaign.id,
      unsubscribeUrl: 'https://example.invalid/desinscription',
      firstName: 'Camille',
    });
    const html = loadEmailTemplate('marketing-message', {...message.templateVars, firstName: 'Camille'});
    const file = path.join(out, `${campaign.id}-${label}.html`);
    fs.writeFileSync(file, html);
    console.log(`${campaign.date}  ${message.subject}\n   → ${file}`);
  }
}
