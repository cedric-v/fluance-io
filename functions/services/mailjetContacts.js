/**
 * Listing paginé des contacts Mailjet (avec leurs propriétés).
 *
 * Pourquoi ce module : `GET /v3/REST/contact` renvoie **10 contacts par défaut**
 * (`Limit=10`, maximum 1000). Les séquences marketing appelaient l'endpoint sans
 * `Limit`/`Offset` : seuls 10 contacts étaient donc réellement traités chaque jour.
 *
 * Le listing se fait en deux requêtes paginées en masse (`/contact` puis
 * `/contactdata`, jointure sur l'identifiant) au lieu d'une requête par contact.
 * Les contacts dont les propriétés manquent dans le listing groupé sont complétés
 * individuellement (filet de sécurité).
 */

const PAGE_SIZE = 1000;
const MAX_PAGES = 50; // garde-fou : 50 000 contacts maximum

function normalizeEmail(email) {
  return String(email || '').toLowerCase().trim();
}

/** Convertit `Data` Mailjet ([{Name, Value}] ou objet) en objet plat. */
function parseContactData(data) {
  if (!data) return {};
  if (Array.isArray(data)) {
    const out = {};
    data.forEach((item) => {
      if (item && item.Name && item.Value !== undefined) out[item.Name] = item.Value;
    });
    return out;
  }
  return typeof data === 'object' ? {...data} : {};
}

async function fetchJson(fetchImpl, url, auth) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {Authorization: `Basic ${auth}`},
  });
  if (!response.ok) {
    throw new Error(`Mailjet ${url.split('?')[0]} → HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * Parcourt toutes les pages d'une ressource Mailjet.
 * @param {Function} fetchImpl
 * @param {string} auth - base64(key:secret)
 * @param {string} resource - ex. 'contact'
 * @param {number} pageSize
 * @returns {Promise<Object[]>}
 */
async function fetchAllPages(fetchImpl, auth, resource, pageSize = PAGE_SIZE) {
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `https://api.mailjet.com/v3/REST/${resource}?Limit=${pageSize}&Offset=${page * pageSize}`;
    const json = await fetchJson(fetchImpl, url, auth);
    const data = Array.isArray(json.Data) ? json.Data : [];
    rows.push(...data);
    if (data.length < pageSize) break;
  }
  return rows;
}

/**
 * @param {Object} params
 * @param {string} params.apiKey
 * @param {string} params.apiSecret
 * @param {Function} [params.fetchImpl=fetch]
 * @param {number} [params.pageSize]
 * @returns {Promise<Array<{email: string, name: string, properties: Object}>>}
 */
async function listAllMailjetContacts({apiKey, apiSecret, fetchImpl = fetch, pageSize = PAGE_SIZE}) {
  const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');

  const contacts = await fetchAllPages(fetchImpl, auth, 'contact', pageSize);
  let dataRows = [];
  try {
    dataRows = await fetchAllPages(fetchImpl, auth, 'contactdata', pageSize);
  } catch (error) {
    // Le listing groupé des propriétés est optionnel : repli contact par contact.
    console.warn(`⚠️ Mailjet contactdata bulk listing failed (${error.message}), per-contact fallback`);
  }

  const propsById = new Map();
  dataRows.forEach((row) => {
    const id = row.ContactID !== undefined ? row.ContactID : row.ID;
    if (id !== undefined) propsById.set(String(id), parseContactData(row.Data));
  });

  const result = [];
  const seen = new Set();
  for (const contact of contacts) {
    const email = normalizeEmail(contact.Email);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    if (contact.IsExcludedFromCampaigns === true) continue;

    let properties = propsById.get(String(contact.ID));
    if (!properties) {
      try {
        const json = await fetchJson(
            fetchImpl,
            `https://api.mailjet.com/v3/REST/contactdata/${encodeURIComponent(email)}`,
            auth,
        );
        properties = parseContactData(json.Data && json.Data[0] && json.Data[0].Data);
      } catch {
        properties = {};
      }
    }
    result.push({email, name: contact.Name || '', properties});
  }
  return result;
}

module.exports = {listAllMailjetContacts, parseContactData, fetchAllPages, PAGE_SIZE};
