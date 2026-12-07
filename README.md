# Fish — Gestion & comptabilité

Application de bureau (Tauri + Vue 3) : devis, factures QR, achats, banque, comptabilité en partie double et TVA suisse. Les données restent en local.

## Lancer

```
npm install
npm run tauri dev      # développement
npm run tauri build    # installateur Windows
```

## Version Linux

Directement sur Ubuntu / Pop!_OS 22.04+ (sans Docker) :

```
sudo apt install libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf pkg-config
npx tauri build --bundles deb
sudo apt install ./src-tauri/target/release/bundle/deb/Fish-Compta_0.3.0_amd64.deb
```

Ou compilée dans Docker (Ubuntu 22.04), depuis Windows, Linux ou Mac, avec Docker démarré :

```
npm run build:linux    # → dist-linux/ : .deb, .rpm, .AppImage
```

- `.deb` (Ubuntu, Debian, Mint) : `sudo apt install ./Fish-Compta_0.3.0_amd64.deb`
- `.rpm` (Fedora, openSUSE) : `sudo dnf install ./Fish-Compta-0.3.0-1.x86_64.rpm`
- `.AppImage` (toutes distributions) : `chmod +x Fish-Compta_0.3.0_amd64.AppImage` puis lancer

Données sous Linux : `~/.local/share/com.fishstudio.colayco/`. La première compilation prend ~15 min, les suivantes quelques minutes (cache Docker).

## Tests

```
npm run test:logique   # écritures équilibrées, TVA effective et TDFN, QR-facture, camt, rapprochements, traitement des documents
```

## Modules

| Écran | Rôle |
|---|---|
| Tableau de bord | CA, résultat, débiteurs/créanciers ouverts, trésorerie, TVA de la période |
| Ventes | Devis → facture → avoir. TVA par ligne, remise, arrondi 0.05, PDF vectoriel avec QR-facture |
| Achats | Factures fournisseurs ventilées par compte de charge et code TVA, pièce jointe |
| Banque | Import camt.053 / camt.054 / CSV, rapprochement automatique et manuel, règles |
| Comptabilité | Journal, saisie d'écritures (OD), grand livre, balance, compte de résultat, bilan |
| TVA | Décompte AFC par chiffres (méthode effective ou TDFN), comptabilisation du décompte |
| Boutique en ligne | Module optionnel WooCommerce : ventes/caisse, inventaire et stock, rapport de stock, comptabilisation des commandes (sans doublon) |
| Paramètres | Entreprise, numérotation, textes, codes TVA, plan comptable, banques, catalogue, sauvegardes |

## Principes comptables

- Le journal est **dérivé** des pièces : une facture émise, une facture fournisseur enregistrée, un mouvement bancaire rapproché ou une écriture manuelle génèrent leurs écritures. Rien n'est saisi deux fois.
- Factures : D 1100 / C produits (net) / C 2200 (TVA). Achats : D charges (net) / D 1170 / C 2000.
- Paiements : rapprochement bancaire (D 1020 / C 1100) ou paiement manuel (caisse…).
- TVA : contre-prestations convenues, date de la pièce. Méthode TDFN : produits bruts, impôt calculé au décompte.
- Numérotation attribuée à l'émission (pas de trous dus aux brouillons supprimés). Formats : `{AAAA}`, `{AA}`, `{MM}`, `{NNNN}`.

## Rapprochement bancaire

Validation automatique seulement si la correspondance est sûre :
référence QR/RF identique **ou** numéro de facture dans le texte, **et** montant exact ; ou règle d'affectation.
Sinon, des suggestions sont proposées (référence, numéro, montant, nom). Un mouvement peut être réparti sur plusieurs pièces/comptes, avec écart soldé (frais, escompte).

## Mode confidentiel et années précédentes

- **Mode confidentiel** (actif par défaut, IA › Réglages) : les documents, les questions et la révision passent par l'IA locale de l'app Kywe (2.7 ou plus récent) installée sur le même PC, même sans réseau. Rien n'est envoyé à Claude, et Kywe en ligne n'a pas accès à Fish. Il n'y a jamais de bascule automatique vers l'IA en ligne.
- **Claude** : le bouton Local / Claude en haut de la page IA change d'IA quand tu veux (clé API Anthropic nécessaire). Kywe en ligne reste bloqué, sauf si tu l'autorises dans les réglages.
- L'IA locale est moins précise : chaque montant lu est recherché dans le texte du document, et seules les factures d'un fournisseur déjà connu peuvent être traitées sans relecture.
- **Années précédentes** (Comptabilité › Années précédentes) : import des bilans et comptes de résultat (PDF, photo, Excel, CSV), comparaison, et mémoire pour l'IA. Aucune écriture n'est créée.

## Passer de Bexio à Fish

Paramètres › Import / export : importer dans l'ordre plan comptable, contacts, articles, journal de l'exercice (ou soldes d'ouverture), factures clients ouvertes, factures fournisseurs ouvertes. CSV ou Excel, colonnes reconnues en FR/DE/EN, correspondance vérifiable avant import. Les factures ouvertes sont importées « en reprise » (pas de double comptabilisation, paiements rapprochables). Chaque import est annulable.

Export : classeur Excel (une feuille par liste) ou fichiers CSV.

## Boîte mail

IA › Réglages › Boîte mail : serveur IMAP (TLS, port 993), identifiant, mot de passe d'application, dossiers à parcourir.
Lecture seule (EXAMINE) : aucun mail n'est marqué lu, déplacé ni supprimé ; le mot de passe est dans `mail_mdp.txt`, hors sauvegardes.

- **Factures reçues par mail** : à chaque traitement, les nouveaux mails dont le sujet ou l'expéditeur évoque une facture (ou tous, en option) voient leurs PDF et images ajoutés aux documents.
- **Justificatifs manquants** : un débit bancaire est à justifier s'il n'est pas rapproché, s'il est relié à une facture fournisseur sans pièce, ou s'il est imputé à une charge (hors salaires 50xx–56xx et frais financiers 69xx) ou à une immobilisation sans pièce. Fish cherche les mails de 45 jours avant à 7 jours après le débit (nom du fournisseur ou montant), récupère les pièces jointes, les fait lire, puis relie automatiquement une pièce au débit seulement si elle est seule à correspondre au centime près, avec une lecture de confiance haute. Le reste est listé dans IA › Traitement automatique.

## Envoi par e-mail

Document › **Envoyer** : e-mail prérempli (modifiable) avec le PDF joint, envoyé depuis la boîte de l'utilisateur (SMTP, TLS obligatoire). Un brouillon est d'abord émis, après confirmation. Les envois sont notés sur le document.
Serveur déduit du serveur IMAP, modifiable dans IA › Réglages › Boîte mail ; textes dans Paramètres › Documents. Code : `src-tauri/src/envoi.rs`, `src/lib/envoi.js`. Kywe ne peut pas envoyer de mail par Fish.

## Lien avec Kywe

Kywe (app Windows, même PC) peut chercher les contacts et documents, et préparer des devis, factures et factures fournisseurs **en brouillon** — jamais d'émission, de numéro ni d'écriture : la validation reste dans Fish. Désactivable dans Paramètres › Modules.

- Serveur local `127.0.0.1:47820` (ou suivant libre), `src-tauri/src/kywe.rs` ; port et jeton aléatoire réécrits à chaque démarrage dans `kywe_pont.json` (dossier des données), supprimé à la fermeture. Requêtes de navigateur refusées.
- Les demandes sont exécutées par l'interface avec les actions de `store.js` : `src/lib/pontKywe.js` (outils `etat`, `apercu`, `chercher_contacts`, `creer_document`, `devis_en_facture`, `lister_documents`, `lire_document`, `creer_achat`, `ouvrir`).
- Tests : `node tests/pontKywe.test.mjs`.

## Données

- `%LOCALAPPDATA%\com.fishstudio.colayco\compta_data.json`, sauvegarde automatique.
- Copies de sécurité : `sauvegardes\jour_<0-6>.json` et `sauvegardes\mois_<AAAA-MM>.json`.
- Au premier lancement, `colayco_data.json` (ancienne version) est migré ; il est laissé intact.

## Structure

```
src/
  store.js           état, persistance, migration, actions (documents, achats, banque)
  lib/compta.js      journal, soldes, grand livre, bilan, résultat, décompte TVA
  lib/calcul.js      calcul des documents par code TVA
  lib/qrbill.js      IBAN/QR-IBAN, références QRR/SCOR, contenu Swiss QR Code
  lib/pdf.js         PDF jsPDF (document + QR-facture)
  lib/camt.js        lecture camt.05x et CSV
  lib/numbering.js   numérotation paramétrable
  lib/defaults.js    plan comptable PME, codes TVA, paramètres
  views/             écrans
  components/        sélecteurs, modale, icônes
```

## Licence

[AGPL-3.0](LICENSE) : utilisation, modification et partage libres ; toute version modifiée distribuée ou proposée en ligne doit publier son code sous la même licence. Fourni sans garantie.
