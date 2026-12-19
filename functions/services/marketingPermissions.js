'use strict';

// Contrôle au moment de l'envoi, y compris pour les clients issus de Firestore.
// Une absence de liste ne crée aucun droit : les critères du parcours restent requis.
async function mailjetAllowsMarketing(email, listId, env = process.env, fetchImpl = fetch) {
  const {MAILJET_API_KEY: key, MAILJET_API_SECRET: secret} = env;
  if (!key || !secret) throw new Error('Mailjet credentials missing');
  const headers = {Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64')};
  const url = 'https://api.mailjet.com/v3/REST/contact/' + encodeURIComponent(email);
  async function read(path) {
    const response = await fetchImpl(url + path, {headers, signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('Mailjet marketing check: HTTP ' + response.status);
    const {Data} = await response.json();
    if (!Array.isArray(Data)) throw new Error('Invalid Mailjet response');
    return Data;
  }

  const [contact] = await read('');
  if (!contact || contact.Email?.toLowerCase() !== email ||
      contact.IsExcludedFromCampaigns !== false || contact.IsSpamComplaining !== false ||
      contact.IsDeleted) return false;

  // getcontactslists expose IsUnsub, même si IsActive reste vrai après le retrait.
  for (let offset = 0; offset < 10000; offset += 100) {
    const rows = await read('/getcontactslists?Limit=100&Offset=' + offset);
    for (const row of rows) {
      if (!Number(row.ListID)) throw new Error('Invalid Mailjet list');
      if (Number(row.ListID) === listId && (row.IsUnsub !== false || row.IsActive !== true)) {
        return false;
      }
    }
    if (rows.length < 100) return true;
  }
  throw new Error('Incomplete Mailjet list check');
}

async function allowsMarketing(email, listId, isUnsubscribed, check = mailjetAllowsMarketing) {
  if (!email || await isUnsubscribed(email)) return false;
  try {
    return await check(email, listId);
  } catch (error) {
    // Conserver la partie transactionnelle des messages mixtes.
    console.warn('Marketing suspendu : contrôle Mailjet indisponible', error.name);
    return false;
  }
}

module.exports = {mailjetAllowsMarketing, allowsMarketing};
