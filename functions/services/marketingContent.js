/**
 * Contenu éditorial des emails de séquence marketing (prospects et clients).
 *
 * Règles de rédaction (voir docs/sequences-marketing.md) :
 * - un seul appel à l'action par email, un préheader, un objet court ;
 * - aucune allégation de santé chiffrée ni témoignage : tout ce qui est affirmé
 *   ici est un fait vérifiable sur le site (durées, formats, offres) ou un
 *   vécu formulé à la première personne ;
 * - tous les liens passent par `withUtm()` (attribution de bout en bout).
 *
 * Chaque builder reçoit un contexte `{firstName, ctaUrl, fiveDaysUrl, site}` et
 * renvoie `{subject, preheader, title, paragraphs[], ctaLabel, ctaUrl}`.
 * Le rendu HTML passe par le template MJML `marketing-message`.
 */

const TRIAL_TERMS = 'Un moyen de paiement est demandé au départ. Après les 14 jours offerts, ' +
  'l’abonnement passe à 14,90 CHF par mois ou 119 CHF par an selon la formule choisie. ' +
  'Vous pouvez résilier avant la fin de l’essai pour ne rien payer.';

const URLS = {
  fiveDaysSignup: 'https://fluance.io/cours-en-ligne/5jours/inscription/',
  challenge21: 'https://fluance.io/cours-en-ligne/21-jours-mouvement/',
  unlimited: 'https://fluance.io/decouvrir-ma-pratique/',
  coachingPro: 'https://cedricv.com/accompagnement/individuel/',
  rdvClarte: 'https://cedricv.com/rdv/clarte/',
  community: 'https://fluance.io/fr/#reseaux-sociaux',
  myPractice: 'https://fluance.io/ma-pratique/',
};

/**
 * Ajoute les paramètres UTM à une URL (sans écraser ceux déjà présents).
 * @param {string} url
 * @param {{campaign: string, content: string, source?: string, medium?: string}} utm
 * @returns {string}
 */
function withUtm(url, {campaign, content, source = 'fluance', medium = 'email'}) {
  const [base, hash = ''] = String(url).split('#');
  const parsed = new URL(base);
  if (!parsed.searchParams.has('utm_source')) parsed.searchParams.set('utm_source', source);
  if (!parsed.searchParams.has('utm_medium')) parsed.searchParams.set('utm_medium', medium);
  if (!parsed.searchParams.has('utm_campaign')) parsed.searchParams.set('utm_campaign', campaign);
  if (content && !parsed.searchParams.has('utm_content')) parsed.searchParams.set('utm_content', content);
  return parsed.toString() + (hash ? `#${hash}` : '');
}

/** Objet personnalisé : « Prénom, texte » ou « Texte » si pas de prénom. */
function withName(firstName, text) {
  if (!firstName) return text.charAt(0).toUpperCase() + text.slice(1);
  return `${firstName}, ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

const SIGNATURE = 'Avec joie de vous retrouver dans cet élan,<br>Cédric';

// ---------------------------------------------------------------------------
// Prospects : 5 jours offerts
// ---------------------------------------------------------------------------

function fiveDaysInvite({firstName}) {
  return {
    subject: withName(firstName, '5 pratiques de 5 minutes, offertes'),
    preheader: 'Un parcours court pour relâcher la pression, sans équipement.',
    title: '5 pratiques offertes pour libérer les tensions',
    paragraphs: [
      'J\'ai rencontré beaucoup de personnes ces derniers temps qui me parlent de tensions ' +
        'dans le corps, de manque d\'énergie ou de trop-plein mental.',
      'Je vous offre un parcours de <strong>5 minutes par jour pendant 5 jours</strong> ' +
        'pour relâcher la pression du quotidien, libérer les tensions et retrouver une ' +
        'présence calme. Aucun équipement, aucun prérequis.',
      'Vous vous inscrivez en une minute et le jour 1 démarre tout de suite.',
    ],
    ctaLabel: 'Commencer les 5 jours offerts',
    ctaUrl: URLS.fiveDaysSignup,
    signature: SIGNATURE,
  };
}

function fiveDaysReminder({firstName}) {
  return {
    subject: withName(firstName, 'cinq minutes pour vous, quand ce sera le bon moment'),
    preheader: 'Le matin, entre deux rendez-vous ou le soir : le parcours s\'adapte à vous.',
    title: 'Cinq minutes pour vous',
    paragraphs: [
      'Si vous avez envie de faire une pause, la première pratique vous attend. Elle dure cinq minutes.',
      'Le matin avant de commencer la journée, entre deux tâches, ou le soir pour déposer ' +
        'ce qui s\'est accumulé : vous choisissez le moment.',
      'Le parcours est offert et vous pouvez vous arrêter quand vous voulez.',
    ],
    ctaLabel: 'Démarrer le jour 1',
    ctaUrl: URLS.fiveDaysSignup,
    signature: SIGNATURE,
  };
}

// ---------------------------------------------------------------------------
// Prospects : défi 21 jours
// ---------------------------------------------------------------------------

function challenge21Intro({firstName, afterFiveDays}) {
  return {
    subject: afterFiveDays ?
      withName(firstName, 'laquelle aimeriez-vous refaire ?') :
      withName(firstName, 'un rendez-vous de quelques minutes avec vous-même'),
    preheader: 'Une pratique par jour pendant 21 jours, à votre rythme.',
    title: afterFiveDays ? 'Une pratique à garder' : '21 jours pour remettre du mouvement',
    paragraphs: [
      afterFiveDays ?
        'Parmi les pratiques de ces cinq jours, y en a-t-il une que vous avez aimé retrouver ? ' +
        'Vous pouvez la refaire demain. Si vous avez seulement essayé la première, reprenez où vous en êtes.' :
        'Pensez à un moment où vous aimeriez faire une pause dans votre journée. ' +
        'Quel mouvement vous ferait plaisir à ce moment-là ?',
      'Si un rendez-vous quotidien vous aide, j’ai préparé un défi de 21 jours, avec une pratique guidée par jour. ' +
        'Il coûte <strong>19 CHF</strong>, en un seul paiement.',
    ],
    ctaLabel: 'Découvrir le déroulement des 21 jours',
    ctaUrl: URLS.challenge21,
    signature: SIGNATURE,
  };
}

function challenge21How({firstName}) {
  return {
    subject: withName(firstName, 'comment se passe le défi 21 jours'),
    preheader: 'Durée, rythme, matériel : les réponses aux questions qu\'on me pose le plus.',
    title: 'Concrètement, comment ça se passe ?',
    paragraphs: [
      '<strong>Combien de temps par jour ?</strong> Quelques minutes. Chaque mini-série est ' +
        'courte pour que vous puissiez la glisser dans votre journée.',
      '<strong>Faut-il du matériel ou de la souplesse ?</strong> Non. Il suffit d\'un peu ' +
        'd\'espace et d\'accepter de vous écouter.',
      '<strong>Et si je rate un jour ?</strong> Vous reprenez là où vous en étiez : ' +
        'le défi est un accompagnement, pas un examen.',
      'Si une de ces questions vous retenait, la page du défi détaille tout le déroulé.',
    ],
    ctaLabel: 'Voir le déroulé du défi',
    ctaUrl: URLS.challenge21,
    signature: SIGNATURE,
  };
}

function challenge21Last({firstName}) {
  return {
    subject: withName(firstName, 'dernier mot sur les 21 jours'),
    preheader: 'Vous pourrez reprendre à votre rythme.',
    title: 'Une dernière invitation',
    paragraphs: [
      'C’est la dernière invitation de cette série. Vous pourrez retrouver le défi à votre rythme.',
      'Si le moment est bon pour vous, c\'est ici : 21 jours pour revenir à votre corps, ' +
        'à votre rythme et sans forcer.',
      'Sinon, aucun souci : vous continuerez à recevoir de temps en temps des idées de ' +
        'pratiques, et vous pouvez revenir quand vous voulez.',
    ],
    ctaLabel: 'Rejoindre le défi 21 jours',
    ctaUrl: URLS.challenge21,
    signature: SIGNATURE,
  };
}

// ---------------------------------------------------------------------------
// Prospects : Fluance Illimité (approche complète en ligne)
// ---------------------------------------------------------------------------

function unlimitedIntro({firstName}) {
  return {
    subject: withName(firstName, 'et si Fluance devenait un rituel ?'),
    preheader: '14 jours offerts pour essayer, sans engagement.',
    title: 'Fluance Illimité : un rituel doux',
    paragraphs: [
      'S\'engager sur un défi de 21 jours d\'un coup n\'est pas toujours simple. ' +
        'Il existe une façon plus progressive de pratiquer.',
      '<strong>Fluance Illimité</strong> donne accès à l\'approche Fluance complète en ligne : ' +
        'des pratiques courtes de mouvement, de souffle et de jeu, avec de nouvelles ' +
        'pratiques chaque semaine. Les pratiques du défi des 21 jours y sont incluses.',
      '<strong>Les 14 premiers jours sont offerts</strong> : vous testez, puis vous décidez ' +
        'si vous continuez.',
    ],
    ctaLabel: 'Découvrir Fluance Illimité',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  };
}

function unlimitedLast({firstName}) {
  return {
    subject: withName(firstName, 'un moment à vous chaque semaine ?'),
    preheader: 'Comment se sent votre corps aujourd\'hui ? Et dans trois mois ?',
    title: 'Un moment à vous',
    paragraphs: [
      'Comment se sent votre corps aujourd\'hui ? Et comment aimeriez-vous qu\'il se ' +
        'sente dans trois mois ?',
      'Fluance n\'est pas une méthode qui force le changement : c\'est un espace où le ' +
        'corps peut se sentir en sécurité pour lâcher prise, semaine après semaine.',
      'Les 14 premiers jours sont offerts. Si c\'est le bon moment, la porte est ouverte.',
    ],
    ctaLabel: 'Essayer 14 jours offerts',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  };
}

function community({firstName}) {
  return {
    subject: withName(firstName, 'on se retrouve aussi ailleurs ?'),
    preheader: 'Groupes, vidéos et inspiration pour garder le réflexe de bouger en conscience.',
    title: 'Fluance, en dehors de votre boîte mail',
    paragraphs: [
      'En complément de ces emails, je vous invite à rejoindre le ' +
        '<a href="https://t.me/+TsD5YCuHvLB7Bdft">groupe Telegram</a> ou le ' +
        '<a href="https://www.facebook.com/groups/fluanceio/">groupe Facebook</a> : ' +
        'c\'est un bon moyen de prendre le réflexe de bouger en conscience et de trouver de ' +
        'l\'inspiration.',
      'Fluance est aussi sur <a href="https://www.youtube.com/@fluanceio">YouTube</a> et ' +
        '<a href="https://www.instagram.com/fluanceio/">Instagram</a>.',
    ],
    ctaLabel: 'Voir tous les liens',
    ctaUrl: URLS.community,
    signature: 'Une bonne pratique et à bientôt,<br>Cédric',
  };
}

// ---------------------------------------------------------------------------
// Leads des blogs (thématique selon le site d'origine)
// ---------------------------------------------------------------------------

const BLOG_THEMES = {
  'techniquesdemeditation': {
    label: 'la méditation',
    welcomeLead:
      'La méditation assise n\'est pas la seule porte d\'entrée vers le calme : le ' +
      'mouvement conscient en est une autre, souvent plus accessible quand le corps est tendu.',
    valueLead:
      'Quand l\'esprit s\'agite, le corps est rarement détendu. Une courte pratique de ' +
      'mouvement et de souffle aide souvent à retrouver une présence plus facile à habiter.',
  },
  'vie-explosive': {
    label: 'l\'élan et le passage à l\'action',
    welcomeLead:
      'Passer à l\'action est plus simple quand on n\'est pas crispé. Dans mon expérience, ' +
      'quelques minutes de mouvement libre suffisent à dénouer ce qui retient l\'élan.',
    valueLead:
      'Quand on veut changer, on pense d\'abord à la tête. Je constate que le corps garde ' +
      'souvent des tensions qui freinent la confiance et l\'élan : les relâcher aide à se lancer.',
  },
  'devperso': {
    label: 'le développement personnel',
    welcomeLead:
      'Comprendre ce qui se joue en soi est un premier pas. Le corps en garde souvent la ' +
      'trace : c\'est pourquoi j\'aime y revenir par le mouvement, simplement et sans forcer.',
    valueLead:
      'On peut lire beaucoup sur la transformation intérieure et pourtant sentir que ' +
      'quelque chose reste coincé. Le mouvement conscient est une voie douce pour le relâcher.',
  },
};

function blogTheme(site) {
  return BLOG_THEMES[site] || BLOG_THEMES['devperso'];
}

function blogWelcome({firstName, site, fiveDaysUrl}) {
  const theme = blogTheme(site);
  return {
    subject: withName(firstName, 'bienvenue, voici une pratique de 5 minutes'),
    preheader: `Un prolongement simple à votre lecture sur ${theme.label}.`,
    title: 'Bienvenue',
    paragraphs: [
      'Merci d\'avoir confirmé votre adresse : votre ressource est bien à vous.',
      theme.welcomeLead,
      'Je vous propose de poursuivre avec <strong>5 pratiques de 5 minutes, offertes</strong>. ' +
        'Comme vous avez déjà confirmé votre adresse, un seul clic suffit : ' +
        'le jour 1 s\'ouvre directement, sans nouveau formulaire.',
    ],
    ctaLabel: 'Ouvrir le jour 1',
    ctaUrl: fiveDaysUrl || URLS.fiveDaysSignup,
    signature: SIGNATURE,
  };
}

function blogValue({firstName, site}) {
  const theme = blogTheme(site);
  return {
    subject: withName(firstName, 'un autre chemin vers la détente'),
    preheader: 'Mouvement, souffle et jeu : une approche que je pratique depuis longtemps.',
    title: 'Revenir par le corps',
    paragraphs: [
      theme.valueLead,
      'Fluance est l\'approche que je pratique et partage : du mouvement libre, du souffle ' +
        'et une part de jeu, en quelques minutes seulement.',
      'Choisissez une pratique selon votre envie du moment.',
    ],
    ctaLabel: 'Choisir ma pratique',
    ctaUrl: URLS.myPractice,
    signature: SIGNATURE,
  };
}

function blogFiveDaysReminder(ctx) {
  const base = fiveDaysReminder(ctx);
  return {...base, ctaUrl: ctx.fiveDaysUrl || base.ctaUrl, ctaLabel: 'Ouvrir le jour 1'};
}

/** Invitation vers Fluance Pro / cedricv.com (blogs orientés élan et développement personnel). */
function proIntro({firstName}) {
  return {
    subject: withName(firstName, 'si vous portez un projet professionnel'),
    preheader: 'Fluance Pro : de la clarté et du focus pour indépendants et dirigeants.',
    title: 'Fluance Pro, pour votre activité',
    paragraphs: [
      'Si vous êtes indépendant, entrepreneur ou dirigeant de TPE/PME, je propose aussi un ' +
        'accompagnement individuel : <strong>Fluance Pro</strong>.',
      'L\'idée : simplifier votre activité, retrouver du focus et construire une ' +
        'organisation plus fluide. Il existe aussi un rendez-vous mensuel en ligne d\'une ' +
        'heure, le <a href="' + URLS.rdvClarte + '">RDV Clarté</a>.',
      'Cet email ne concerne que celles et ceux que le sujet intéresse : sinon, ignorez-le ' +
        'simplement, la suite reste centrée sur le mouvement.',
    ],
    ctaLabel: 'Découvrir Fluance Pro',
    ctaUrl: URLS.coachingPro,
    signature: SIGNATURE,
  };
}

// ---------------------------------------------------------------------------
// Clients du défi 21 jours : invitation vers Fluance Illimité (J+1, J+4, J+8)
// ---------------------------------------------------------------------------

const POST_CHALLENGE = {
  1: ({firstName}) => ({
    subject: withName(firstName, 'bravo, et maintenant ?'),
    preheader: 'Garder l\'élan acquis pendant 21 jours, sans forcer.',
    title: 'Bravo pour ces 21 jours',
    paragraphs: [
      'Voilà déjà 21 jours depuis le début du défi. Quel moment avez-vous préféré ?',
      'Si vous avez envie de retrouver une pratique, elle reste disponible dans votre espace.',
      '<strong>Fluance Illimité</strong> propose de nouvelles pratiques chaque semaine, ' +
        'toujours courtes, pour continuer à entretenir votre corps sans le forcer. ' +
        '<strong>Les 14 premiers jours sont offerts.</strong>',
    ],
    ctaLabel: 'Découvrir la suite de votre parcours',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  }),
  4: ({firstName}) => ({
    subject: withName(firstName, 'un repère pour retrouver votre pratique'),
    preheader: 'Choisissez un geste que vous faites déjà chaque jour.',
    title: 'Une pause après le café ?',
    paragraphs: [
      'Pensez à un geste familier, comme poser votre tasse ou fermer votre ordinateur.',
      'La prochaine fois, prenez un instant pour sentir vos pieds au sol. ' +
        'Si vous en avez envie, refaites un mouvement que vous avez aimé pendant le défi.',
      'Vous pouvez garder ce petit rendez-vous tel quel, ou choisir une autre pratique selon votre envie du jour.',
    ],
    ctaLabel: 'Choisir ma pratique du jour',
    ctaUrl: URLS.myPractice,
    signature: SIGNATURE,
  }),
  8: ({firstName}) => ({
    subject: withName(firstName, 'quelle pratique aimeriez-vous garder ?'),
    preheader: 'Comment aimeriez-vous que votre corps se sente dans trois mois ?',
    title: 'Une pratique à garder',
    paragraphs: [
      'Comment se sent votre corps aujourd\'hui ? Et comment aimeriez-vous qu\'il se sente ' +
        'dans trois ou six mois ?',
      'Si vous souhaitez garder cet élan, <strong>Fluance Illimité</strong> peut devenir ' +
        'votre rituel hebdomadaire. Fluance ne force pas le changement : c\'est un espace où ' +
        'le corps peut se sentir en sécurité pour lâcher prise.',
      'Cette série se termine ici. <strong>14 jours offerts</strong> si le moment est bon.',
    ],
    ctaLabel: 'Rejoindre Fluance Illimité',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  }),
};

// ---------------------------------------------------------------------------
// Boucle d'offres clients (une offre après l'autre, jamais deux fois)
// ---------------------------------------------------------------------------

const OFFER_CONTENT = {
  '21jours': ({firstName}) => ({
    subject: withName(firstName, 'et si vous essayiez le défi 21 jours ?'),
    preheader: '21 mini-séries pour installer un rythme doux.',
    title: 'Le défi 21 jours',
    paragraphs: [
      'Merci d\'être dans l\'aventure Fluance. Une autre façon de pratiquer est le défi ' +
        '<strong>21 jours pour remettre du mouvement</strong> : 21 mini-séries guidées, ' +
        'pour installer un rythme.',
    ],
    ctaLabel: 'Découvrir le défi 21 jours',
    ctaUrl: URLS.challenge21,
    signature: SIGNATURE,
  }),
  'complet': ({firstName}) => ({
    subject: withName(firstName, 'continuer avec Fluance Illimité'),
    preheader: '14 jours offerts pour essayer.',
    title: 'Fluance Illimité',
    paragraphs: [
      'Pour garder un élan dans la durée, <strong>Fluance Illimité</strong> propose de ' +
        'nouvelles pratiques chaque semaine, courtes et accessibles chez vous.',
      '<strong>Les 14 premiers jours sont offerts.</strong>',
    ],
    ctaLabel: 'Découvrir Fluance Illimité',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  }),
  'pro': ({firstName}) => ({
    subject: withName(firstName, 'une idée pour votre activité professionnelle'),
    preheader: 'Fluance Pro : accompagnement individuel pour indépendants et dirigeants.',
    title: 'Fluance Pro',
    paragraphs: [
      'Je propose aussi un accompagnement individuel pour les indépendants, entrepreneurs ' +
        'et dirigeants de TPE/PME : <strong>Fluance Pro</strong>.',
      'Si cela ne vous concerne pas, ignorez simplement cet email : c\'est la dernière idée ' +
        'que j\'ai à vous proposer pour l\'instant.',
    ],
    ctaLabel: 'Découvrir Fluance Pro',
    ctaUrl: URLS.coachingPro,
    signature: SIGNATURE,
  }),
};

// ---------------------------------------------------------------------------
// Comptes gratuits « Ma pratique » (activation puis passage à Fluance Illimité)
// ---------------------------------------------------------------------------

function freeFirstPractice({firstName}) {
  return {
    subject: withName(firstName, 'votre première pratique vous attend'),
    preheader: 'Choisissez selon votre état du moment, 3 à 15 minutes.',
    title: 'Votre espace Ma pratique est prêt',
    paragraphs: [
      'Votre compte est créé. Dans <strong>Ma pratique</strong>, vous choisissez ce dont vous avez ' +
        'besoin (tendu, fatigué, mentalement chargé, envie de bouger) et une pratique courte vous est proposée.',
      'Si vous n\'avez que quelques minutes, c\'est suffisant : commencez par une seule pratique aujourd\'hui.',
    ],
    ctaLabel: 'Choisir ma pratique du jour',
    ctaUrl: URLS.myPractice,
    signature: SIGNATURE,
  };
}

function freeRoutine({firstName}) {
  return {
    subject: withName(firstName, 'installer un rendez-vous avec vous-même'),
    preheader: 'Favoris, historique et rappels de pratique.',
    title: 'Faire de la pratique un rendez-vous',
    paragraphs: [
      'Ce qui aide le plus, c\'est la régularité plutôt que la durée. Dans Ma pratique, vous pouvez ' +
        'garder vos pratiques préférées en favoris et recevoir un rappel par email à l\'heure qui vous convient.',
      'Quelques minutes, au même moment de la journée, suffisent pour que cela devienne un repère.',
    ],
    ctaLabel: 'Ouvrir Ma pratique',
    ctaUrl: URLS.myPractice,
    signature: SIGNATURE,
  };
}

function freeUpgradeIntro({firstName}) {
  return {
    subject: withName(firstName, 'toutes les pratiques, 14 jours offerts'),
    preheader: 'Fluance Illimité : l\'approche complète en ligne.',
    title: 'Aller plus loin avec Fluance Illimité',
    paragraphs: [
      'Vous avez découvert les premières pratiques gratuites. <strong>Fluance Illimité</strong> ouvre toute la ' +
        'bibliothèque : parcours, nouvelles pratiques chaque semaine et le défi des 21 jours, inclus.',
    ],
    ctaLabel: 'Essayer 14 jours offerts',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  };
}

function freeUpgradeLast({firstName}) {
  return {
    subject: withName(firstName, 'un dernier mot sur Fluance Illimité'),
    preheader: 'Si le moment est bon, la porte est ouverte.',
    title: 'Un dernier mot',
    paragraphs: [
      'Vous pouvez très bien continuer avec les pratiques gratuites. Si l\'envie de varier ou de suivre ' +
        'un parcours guidé se fait sentir, <strong>Fluance Illimité</strong> est là, 14 jours offerts.',
      'Et si vous préférez un cadre quotidien, le défi des 21 jours est inclus dans l\'abonnement.',
    ],
    ctaLabel: 'Découvrir Fluance Illimité',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  };
}

const CONTENT = {
  'five-days-invite': fiveDaysInvite,
  'five-days-reminder': fiveDaysReminder,
  'challenge21-intro': (ctx) => challenge21Intro({...ctx, afterFiveDays: false}),
  'challenge21-intro-after5': (ctx) => challenge21Intro({...ctx, afterFiveDays: true}),
  'challenge21-how': challenge21How,
  'challenge21-last': challenge21Last,
  'unlimited-intro': unlimitedIntro,
  'unlimited-last': unlimitedLast,
  'community': community,
  'blog-welcome': blogWelcome,
  'blog-value': blogValue,
  'blog-five-days-reminder': blogFiveDaysReminder,
  'pro-intro': proIntro,
  'free-first-practice': freeFirstPractice,
  'free-routine': freeRoutine,
  'free-upgrade-intro': freeUpgradeIntro,
  'free-upgrade-last': freeUpgradeLast,
};

module.exports = {TRIAL_TERMS, CONTENT, OFFER_CONTENT, POST_CHALLENGE, URLS, withUtm, withName, BLOG_THEMES};
