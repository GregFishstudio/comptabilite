// Valeurs par défaut : plan comptable PME suisse, codes TVA, paramètres.

// type : actif | passif | charge | produit
const C = (numero, nom, type) => ({ numero, nom, type, actif: true })

export const PLAN_COMPTABLE = [
  // 1 — Actifs
  C('1000', 'Caisse', 'actif'),
  C('1020', 'Banque', 'actif'),
  C('1060', 'Titres', 'actif'),
  C('1091', 'Encaissements en transit (cartes, en ligne)', 'actif'),
  C('1100', 'Créances clients (débiteurs)', 'actif'),
  C('1109', 'Ducroire', 'actif'),
  C('1170', 'Impôt préalable TVA s/ matériel et services', 'actif'),
  C('1171', 'Impôt préalable TVA s/ investissements', 'actif'),
  C('1176', 'Impôt anticipé à récupérer', 'actif'),
  C('1190', 'Autres créances à court terme', 'actif'),
  C('1200', 'Stocks de marchandises', 'actif'),
  C('1210', 'Stocks de matières premières', 'actif'),
  C('1260', 'Stocks de produits finis', 'actif'),
  C('1280', 'Travaux en cours', 'actif'),
  C('1300', 'Actifs de régularisation', 'actif'),
  C('1500', 'Machines et appareils', 'actif'),
  C('1510', 'Mobilier et installations', 'actif'),
  C('1520', 'Machines de bureau, informatique', 'actif'),
  C('1530', 'Véhicules', 'actif'),
  C('1540', 'Outillage', 'actif'),
  // 2 — Passifs
  C('2000', 'Dettes fournisseurs (créanciers)', 'passif'),
  C('2030', 'Acomptes de clients', 'passif'),
  C('2100', 'Dettes bancaires', 'passif'),
  C('2200', 'TVA due', 'passif'),
  C('2201', 'Décompte TVA', 'passif'),
  C('2206', 'Impôt anticipé dû', 'passif'),
  C('2210', 'Autres dettes à court terme', 'passif'),
  C('2270', 'Assurances sociales', 'passif'),
  C('2279', 'Impôt à la source', 'passif'),
  C('2290', 'Salaires nets à payer', 'passif'),
  C('2300', 'Passifs de régularisation', 'passif'),
  C('2450', 'Emprunts', 'passif'),
  C('2500', 'Dettes envers les associés', 'passif'),
  C('2600', 'Provisions', 'passif'),
  C('2800', 'Capital social', 'passif'),
  C('2900', 'Réserve légale issue du capital', 'passif'),
  C('2950', 'Réserve légale issue du bénéfice', 'passif'),
  C('2970', 'Bénéfice / perte reporté', 'passif'),
  C('2979', 'Bénéfice / perte de l\'exercice', 'passif'),
  // 3 — Produits
  C('3000', 'Ventes de produits fabriqués', 'produit'),
  C('3200', 'Ventes de marchandises', 'produit'),
  C('3400', 'Prestations de services', 'produit'),
  C('3600', 'Autres produits', 'produit'),
  C('3800', 'Déductions sur ventes', 'produit'),
  C('3805', 'Pertes sur créances', 'produit'),
  C('3809', 'Différences d\'arrondi', 'produit'),
  // 4 — Charges de matériel
  C('4000', 'Charges de matières premières', 'charge'),
  C('4200', 'Achats de marchandises', 'charge'),
  C('4400', 'Prestations de tiers', 'charge'),
  C('4900', 'Déductions obtenues sur achats', 'charge'),
  // 5 — Personnel
  C('5000', 'Salaires', 'charge'),
  C('5700', 'Charges sociales', 'charge'),
  C('5720', 'Prévoyance professionnelle (LPP)', 'charge'),
  C('5730', 'Assurance accidents', 'charge'),
  C('5800', 'Autres charges de personnel', 'charge'),
  C('5820', 'Frais de déplacement', 'charge'),
  // 6 — Autres charges d'exploitation
  C('6000', 'Loyer', 'charge'),
  C('6040', 'Nettoyage', 'charge'),
  C('6100', 'Entretien et réparations', 'charge'),
  C('6200', 'Charges de véhicules', 'charge'),
  C('6300', 'Assurances', 'charge'),
  C('6400', 'Énergie et déchets', 'charge'),
  C('6500', 'Frais d\'administration', 'charge'),
  C('6503', 'Fiduciaire et conseil', 'charge'),
  C('6510', 'Téléphone, internet', 'charge'),
  C('6513', 'Frais de port', 'charge'),
  C('6570', 'Informatique, logiciels', 'charge'),
  C('6600', 'Publicité', 'charge'),
  C('6640', 'Frais de représentation', 'charge'),
  C('6700', 'Autres charges d\'exploitation', 'charge'),
  C('6800', 'Amortissements', 'charge'),
  C('6900', 'Charges financières', 'charge'),
  C('6940', 'Frais bancaires', 'charge'),
  C('6950', 'Produits financiers', 'produit'),
  // 7–8 — Hors exploitation
  C('7000', 'Produits accessoires', 'produit'),
  C('8000', 'Charges hors exploitation', 'charge'),
  C('8100', 'Produits hors exploitation', 'produit'),
  C('8500', 'Charges extraordinaires', 'charge'),
  C('8510', 'Produits extraordinaires', 'produit'),
  C('8900', 'Impôts directs', 'charge'),
  // 9 — Clôture
  C('9100', 'Bilan d\'ouverture', 'passif'),
]

// type : vente | achat | invest
// chiffre : chiffre du formulaire AFC (méthode effective)
export const CODES_TVA = [
  { id: 'UN81', libelle: 'Ventes — taux normal', taux: 8.1, type: 'vente', compte: '2200', chiffre: '303', actif: true },
  { id: 'UR26', libelle: 'Ventes — taux réduit', taux: 2.6, type: 'vente', compte: '2200', chiffre: '313', actif: true },
  { id: 'UH38', libelle: 'Ventes — hébergement', taux: 3.8, type: 'vente', compte: '2200', chiffre: '343', actif: true },
  { id: 'UEX', libelle: 'Ventes exonérées (export)', taux: 0, type: 'vente', compte: '2200', chiffre: '220', actif: true },
  { id: 'UEXC', libelle: 'Ventes exclues du champ', taux: 0, type: 'vente', compte: '2200', chiffre: '230', actif: true },
  { id: 'VM81', libelle: 'Impôt préalable mat./serv. — normal', taux: 8.1, type: 'achat', compte: '1170', chiffre: '400', actif: true },
  { id: 'VM26', libelle: 'Impôt préalable mat./serv. — réduit', taux: 2.6, type: 'achat', compte: '1170', chiffre: '400', actif: true },
  { id: 'VM38', libelle: 'Impôt préalable mat./serv. — hébergement', taux: 3.8, type: 'achat', compte: '1170', chiffre: '400', actif: true },
  { id: 'VI81', libelle: 'Impôt préalable investissements — normal', taux: 8.1, type: 'invest', compte: '1171', chiffre: '405', actif: true },
]

export const NUMEROTATION = {
  devis: { format: 'DEV-{AAAA}-{NNNN}', reset: 'annuel', compteurs: {} },
  facture: { format: 'FAC-{AAAA}-{NNNN}', reset: 'annuel', compteurs: {} },
  avoir: { format: 'AV-{AAAA}-{NNNN}', reset: 'annuel', compteurs: {} },
  achat: { format: 'ACH-{AAAA}-{NNNN}', reset: 'annuel', compteurs: {} },
  ecriture: { format: 'OD-{AAAA}-{NNNN}', reset: 'annuel', compteurs: {} },
  contact: { format: '{NNNN}', reset: 'jamais', compteurs: {} },
}

export const ATELIER = {
  metaux: [
    { id: 1, nom: 'Or fin 24K', prixGramme: 68.5, symboleAPI: 'gold' },
    { id: 2, nom: 'Or 18K', prixGramme: 53.2, symboleAPI: null },
    { id: 3, nom: 'Argent 925', prixGramme: 0.95, symboleAPI: 'silver' },
  ],
  diamants: [],
  cirePerdue: 45,
  impression3d: 35,
  perteMetal: 8,
  tauxHoraire: 90,
}

export function etatParDefaut() {
  const annee = new Date().getFullYear()
  return {
    version: 2,
    entreprise: {
      nom: '', rue: '', numeroRue: '', npa: '', localite: '', pays: 'CH',
      telephone: '', email: '', web: '', ide: '', tvaNumero: '',
      logo: '', logoHauteur: 22,
    },
    parametres: {
      devise: 'CHF',
      exercice: { debut: `${annee}-01-01`, fin: `${annee}-12-31` },
      tva: {
        assujetti: true,
        methode: 'effective', // effective | tdfn
        periodicite: 'trimestrielle', // trimestrielle | semestrielle | annuelle
        prixTTC: true,
        tdfnTaux1: 0, tdfnTaux2: 0,
        codeVenteDefaut: 'UN81',
        codeAchatDefaut: 'VM81',
      },
      numerotation: JSON.parse(JSON.stringify(NUMEROTATION)),
      documents: {
        delaiPaiement: 30,
        validiteDevis: 30,
        arrondi05: true,
        referenceType: 'auto', // auto | QRR | SCOR | NON
        dossierPDF: '',
        sousDossierClient: true,
        textes: {
          devisIntro: '',
          devisPied: 'Devis valable 30 jours.',
          factureIntro: '',
          facturePied: 'Payable à 30 jours net. Merci de votre confiance.',
          avoirPied: '',
          devisMail: 'Bonjour,\n\nVous trouverez ci-joint notre devis {numero} d\'un montant de {montant}, valable jusqu\'au {echeance}.\n\nNous restons à votre disposition pour toute question.\n\nMeilleures salutations\n{entreprise}',
          factureMail: 'Bonjour,\n\nVous trouverez ci-joint notre facture {numero} d\'un montant de {montant}, payable jusqu\'au {echeance}.\n\nMerci de votre confiance.\n\nMeilleures salutations\n{entreprise}',
          avoirMail: 'Bonjour,\n\nVous trouverez ci-joint notre avoir {numero} d\'un montant de {montant}.\n\nMeilleures salutations\n{entreprise}',
        },
      },
      comptes: {
        debiteurs: '1100', creanciers: '2000', ventes: '3200', achats: '4200',
        arrondi: '3809', ecart: '3800', decompteTva: '2201', ouverture: '9100',
      },
      // Taux 2026 courants — à adapter selon la caisse AVS, l'assureur LAA/IJM et la caisse LPP
      salaires: {
        heuresSemaine: 42,
        employe: { avs: 5.3, ac: 1.1, acPlafond: 148200, aanp: 1.2, ijm: 0.5 },
        employeur: { avs: 5.3, ac: 1.1, aap: 0.4, ijm: 0.5, caf: 1.2, fraisAdmin: 3 },
        comptes: { brut: '5000', chargesSociales: '5700', lpp: '5720', frais: '5820', assurances: '2270', impotSource: '2279', aPayer: '2290' },
      },
    },
    modules: { pointeuse: true, salaires: true, ia: true, kywe: true },
    employes: [],
    pointages: [],
    fichesSalaire: [],
    pieces: [],
    // Boîte mail : lecture (IMAP, rien n'est modifié) et envoi des documents (SMTP). Le mot de passe est dans un fichier à part (mail_mdp.txt).
    // curseurs : dernier message lu par dossier ; recherches/pistes : recherche des justificatifs manquants, par mouvement bancaire
    mail: { hote: '', port: 993, utilisateur: '', dossiers: ['INBOX'], depuis: '', actif: true, toutesPiecesJointes: false, chercherManquants: true,
      smtpHote: '', smtpPort: '', expediteur: '', envoiCopie: true, // envoi des documents ; serveur vide = déduit du serveur IMAP
      curseurs: {}, libelles: {}, dernierReleve: '', recherches: {} },
    // Bilans et comptes de résultat des années précédentes (mémoire : aucune écriture)
    exercicesAnterieurs: [],
    // confidentiel : IA locale de Kywe uniquement, rien n'est envoyé à Claude ni à Kywe en ligne ; memoire : ce que l'IA doit retenir
    ia: { confidentiel: true, kyweEnLigne: false, memoire: '', dossier: '', dernierScan: '', auto: true, rapprochementIA: true, revision: true, propositions: [], dernierRapport: null,
      modeles: { lecture: 'claude-opus-5-5', banque: 'claude-opus-5-5', revision: 'claude-opus-5-5', assistant: 'claude-opus-5-5' }, consommation: {} },
    codesTva: JSON.parse(JSON.stringify(CODES_TVA)),
    comptes: JSON.parse(JSON.stringify(PLAN_COMPTABLE)),
    comptesBancaires: [
      { id: 'b1', nom: 'Compte courant', iban: '', qrIban: '', compte: '1020' },
    ],
    contacts: [],
    articles: [],
    atelier: JSON.parse(JSON.stringify(ATELIER)),
    documents: [],
    achats: [],
    ecritures: [],
    transactions: [],
    imports: [],
    regles: [],
    decomptesTva: [],
    importsDonnees: [],
    woocommerce: {
      actif: false, url: '', consumerKey: '', consumerSecret: '',
      compteVentes: '3200', codeTva: 'UN81',
      comptesPaiement: { especes: '1000', cod: '1000', autres: '1091' },
      comptabilisees: {}, produitsCache: [], produitsMaj: '',
    },
  }
}
