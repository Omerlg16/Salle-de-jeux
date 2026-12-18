# Salle de jeux

Application de gestion d'une salle de jeux vidéo (PS4 / PS3) : parties, recettes, dépenses, contrôle de caisse, dettes des propriétaires et bilans hebdomadaires, mensuels, trimestriels et annuels.

- App web installable sur téléphone (« Ajouter à l'écran d'accueil »).
- Fonctionne hors ligne : les saisies sont gardées sur le téléphone et envoyées dès que le réseau revient.
- Serveur : Supabase (base de données, comptes, temps réel).
- Trois rôles : super utilisateur, patron, gérant.

## Mise en route (une seule fois)

1. **Créer la base** : Supabase > SQL Editor > New query, coller le contenu de `supabase/schema.sql`, cliquer sur Run.
2. **Désactiver la confirmation par e-mail** : Supabase > Authentication > Sign In / Providers > Email, décocher « Confirm email », enregistrer. Les comptes utilisent des identifiants simples (ex. `gerant`), pas de vraies adresses.
3. **Ouvrir l'app**, cliquer sur « Créer le compte du super utilisateur ». Le premier compte créé devient super utilisateur.
4. Dans **Réglages > Nouveau compte**, créer les comptes des patrons et du gérant.

## Fichiers

- `index.html`, `app.js` : l'application.
- `config.js` : adresse du serveur et clé publique (publishable).
- `supabase/schema.sql` : tables, règles d'accès et données de départ (tarifs, postes, charges).
- `sw.js`, `manifest.json` : installation sur téléphone et mode hors ligne.
- `vendor/supabase.js` : bibliothèque Supabase (v2.45.4), incluse pour marcher hors ligne.

## Règles de sécurité (dans la base)

- Le prix d'une partie vient toujours du tarif, jamais d'une saisie.
- Le gérant ne peut que démarrer, terminer une partie ou demander une annulation. Il ne voit pas la caisse attendue.
- Aucun mouvement (partie, dépense, caisse, dette) ne peut être supprimé.
- Seul le super utilisateur change les tarifs, les postes, les charges et les comptes.
