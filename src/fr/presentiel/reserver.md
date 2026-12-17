---
layout: base.njk
title: Réserver un cours - Cours en présentiel
description: "Réservez votre place pour les cours Fluance en présentiel à Fribourg"
locale: fr
permalink: /presentiel/reserver/
markdownAlternate: /agent/presentiel-reserver-fr.md
# Pré-connexion aux origines tierces utilisées par la page : l'API de
# réservation (liste des cours) et Stripe. Injecté dans le <head> par
# base.njk — réduit la latence (DNS + TLS) avant le fetch des cours.
preconnects:
  - href: https://europe-west1-fluance-protected-content.cloudfunctions.net
    crossorigin: true
  - href: https://js.stripe.com
---

<section class="max-w-6xl mx-auto px-6 md:px-12 py-16">
  <header class="text-center mb-12">
    <h1 class="text-4xl font-semibold text-[#3E3A35] mb-4">Réserver un cours</h1>
    <p class="text-lg text-[#3E3A35]/70 max-w-2xl mx-auto">
      Choisissez le créneau qui vous convient et réservez votre place en quelques clics.
    </p>
  </header>

  <!-- Liste des cours disponibles -->
  <!-- Lance la requête des cours dès la lecture du HTML, en parallèle du
       téléchargement de booking.js, qui la réutilise au premier affichage. -->
  <script>
    try {
      window.__fluanceCoursesRequest = fetch('https://europe-west1-fluance-protected-content.cloudfunctions.net/getAvailableCourses')
        .then(function (r) { return r.json(); });
      window.__fluanceCoursesRequest.catch(function () {});
    } catch (e) {}
  </script>
  <div id="courses-list" class="grid md:grid-cols-2 lg:grid-cols-3 gap-6 mb-12">
    <div class="col-span-full text-center py-12">
      <div class="animate-spin w-8 h-8 border-4 border-fluance border-t-transparent rounded-full mx-auto mb-4"></div>
      <p class="text-[#3E3A35]/60">Chargement des cours disponibles...</p>
    </div>
  </div>

  <!-- Informations sur les tarifs -->
  <div class="bg-white rounded-2xl shadow-lg p-8 mb-12">
    <h2 class="text-2xl font-semibold text-fluance mb-6 text-center">Nos formules</h2>
    <div class="grid md:grid-cols-4 gap-6 mb-8">
      <div class="text-center p-4 rounded-xl border-2 border-green-200 bg-green-50">
        <span class="inline-block bg-green-500 text-white text-xs px-3 py-1 rounded-full mb-3">OFFERT</span>
        <h3 class="font-semibold text-[#3E3A35] mb-1">Cours d'essai</h3>
        <p class="text-2xl font-bold text-green-600 mb-2">Gratuit</p>
        <p class="text-sm text-[#3E3A35]/60">Première séance offerte</p>
      </div>
      <div class="text-center p-4 rounded-xl border-2 border-gray-200">
        <h3 class="font-semibold text-[#3E3A35] mb-1">À la carte</h3>
        <p class="text-2xl font-bold text-fluance mb-2">25 CHF TTC</p>
        <p class="text-sm text-[#3E3A35]/60">Séance unique</p>
      </div>
      <div class="text-center p-4 rounded-xl border-2 border-fluance bg-fluance/5 relative">
        <span class="absolute -top-3 left-1/2 -translate-x-1/2 bg-fluance text-white text-xs px-3 py-1 rounded-full">POPULAIRE</span>
        <h3 class="font-semibold text-[#3E3A35] mb-1">Flow Pass</h3>
        <p class="text-2xl font-bold text-fluance mb-2">210 CHF TTC</p>
        <p class="text-sm text-[#3E3A35]/60">10 séances à votre rythme (valide durant 12 mois)</p>
      </div>
      <div class="text-center p-4 rounded-xl border-2 border-[#E6B84A] bg-[#E6B84A]/5 relative">
        <span class="absolute -top-3 left-1/2 -translate-x-1/2 bg-[#E6B84A] text-[#7A1F3D] text-xs px-3 py-1 rounded-full font-semibold">ILLIMITÉ</span>
        <h3 class="font-semibold text-[#3E3A35] mb-1">Pass Semestriel</h3>
        <p class="text-2xl font-bold text-[#E6B84A] mb-2">340 CHF TTC</p>
        <p class="text-sm text-[#3E3A35]/60">Illimité pendant 6 mois</p>
      </div>
    </div>
    <div class="mt-8 p-4 bg-yellow-50 border border-yellow-200 rounded-xl text-center">
      <p class="text-[#3E3A35]"><strong>Offre spéciale lancement pour les retraités :</strong> -50 % sur le Flow Pass et le Pass Semestriel avec le code <span class="bg-yellow-200 px-2 py-0.5 rounded font-mono font-bold text-fluance">RETRAITE50</span></p>
    </div>
  </div>

  <!-- Moyens de paiement -->
  <div class="text-center mb-8">
    <p class="text-sm text-[#3E3A35]/60 mb-4">Moyens de paiement acceptés</p>
    <div class="flex flex-wrap items-center justify-center gap-4">
      <img src="{{ '/assets/img/payment-logos/visa.svg' | relativeUrl }}" alt="VISA" class="h-8 object-contain" loading="lazy">
      <img src="{{ '/assets/img/payment-logos/mastercard.svg' | relativeUrl }}" alt="Mastercard" class="h-8 object-contain" loading="lazy">
      <img src="{{ '/assets/img/payment-logos/twint.svg' | relativeUrl }}" alt="TWINT" class="h-8 object-contain" loading="lazy">
      <img src="{{ '/assets/img/payment-logos/apple-pay.svg' | relativeUrl }}" alt="Apple Pay" class="h-8 object-contain" loading="lazy">
      <img src="{{ '/assets/img/payment-logos/google-pay.svg' | relativeUrl }}" alt="Google Pay" class="h-8 object-contain" loading="lazy">
      <span class="text-[#3E3A35]/60 text-sm">ou espèces sur place</span>
    </div>
    <p class="text-xs text-[#3E3A35]/50 mt-3">💡 Pour le paiement en espèces, merci d'apporter le montant exact</p>
  </div>
</section>

<!-- Modal de réservation (contenu généré dynamiquement par JavaScript) -->
<div id="booking-modal" class="hidden fixed inset-0 z-50 bg-black/50 items-center justify-center p-4">
  <div class="modal-content bg-white rounded-2xl shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto">
    <!-- Le contenu est généré dynamiquement par booking.js -->
  </div>
</div>

<!-- Script de réservation -->
{% stripeConfig %}
<script src="https://js.stripe.com/v3/" async></script>
<script src="{{ '/assets/js/booking.js' | relativeUrl }}?v={{ version }}" defer></script>
