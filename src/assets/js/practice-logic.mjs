/**
 * practice-logic.mjs — logique pure du compagnon « Ma pratique » (sans DOM).
 *
 * Extraite de practice-companion.mjs pour pouvoir être testée
 * (functions/test/practiceCompanion.test.js).
 */

/** Échappe une valeur pour l'insérer dans du HTML. */
export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Recommandations (règle simple et explicable) : pratiques correspondant au
 * besoin, accessibles à la personne, triées par priorité puis durée, 3 max.
 *
 * @param {{practices: Object[]}} catalog
 * @param {string} needId
 * @param {Map<string,string>|Set<string>} accessibleProtected contentId accessibles (droits résolus côté serveur)
 * @returns {Object[]}
 */
export function recommendationsFor(catalog, needId, accessibleProtected) {
  const all = Array.isArray(catalog && catalog.practices) ? catalog.practices : [];
  const accessible = accessibleProtected || new Map();
  return all
    .filter(function (p) { return Array.isArray(p.needs) && p.needs.indexOf(needId) !== -1; })
    .filter(function (p) {
      // Doublon gratuit d'une pratique premium déjà accessible → masqué.
      if (p.source === 'free' && p.duplicateOf && accessible.has(p.duplicateOf)) return false;
      if (p.source === 'free') return true; // gratuit : accessible à tout utilisateur connecté
      if (p.source === 'protected') return accessible.has(p.contentId);
      return false;
    })
    .sort(function (a, b) {
      const pa = a.priority || 0;
      const pb = b.priority || 0;
      if (pb !== pa) return pb - pa;
      return (a.durationMin || 99) - (b.durationMin || 99);
    })
    .slice(0, 3);
}
