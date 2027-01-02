# FreeSeek · Guide d’utilisation

[FreeSeek](../locales/fr/README.md) · [Essayer en ligne](https://wikg1018.github.io/FreeSeekApp/) · [Guides](https://wikg1018.github.io/FreeSeekApp/fr/#guides) · [Autres langues](../README.md#languages)

## Obtenir FreeSeek

Choisissez l’APK sur Android et l’installateur x64 sur Windows. Pour la version web, le fournisseur doit autoriser les connexions depuis un navigateur. [Versions et sommes de contrôle](https://github.com/WikG1018/FreeSeekApp/releases/latest)

Sur iPhone ou iPad, ouvrez la version web dans Safari, puis choisissez « Sur l’écran d’accueil » dans le menu de partage. Utilisez ensuite la même icône. Avant de changer de navigateur, exportez vos discussions dans un ZIP.

> FreeSeek propose 13 langues sur Android, Windows et le Web. Vous pouvez utiliser la langue du système ou en choisir une autre dans l’application.

## Langue de l’application

Sur le web, ouvrez **Réglages → Apparence et langue → Langue de l’application** et recherchez « Français ». La première sélection nécessite une connexion. Choisissez **Utiliser la langue du système** pour suivre la langue de l’appareil. Les anciens messages restent dans leur langue d’origine. Pour obtenir des réponses en français, précisez-le dans le chat.

## Configurer une clé API DeepSeek dans FreeSeek

Vous pouvez lire votre historique sans clé. Pour envoyer un message, créez votre clé sur la plateforme DeepSeek.

1. **Créer une clé personnelle** Ouvrez le lien officiel ci-dessous, connectez-vous puis créez une clé dans API Keys. Gardez-la à l’abri des regards, y compris dans vos messages et captures.
2. **Vérifier la connexion** Ouvrez DeepSeek dans « Réglages → Service API », collez la clé et choisissez « Vérifier et enregistrer ».
3. **Faire un essai** Dans une nouvelle discussion, demandez « Réponds simplement oui ». Consultez ensuite la consommation sur la plateforme.
4. **En cas d’erreur** Vérifiez la clé et le solde du compte API. Si seule la version web échoue, essayez l’application Android ou Windows pour isoler une restriction du navigateur.

DeepSeek traite les recharges et les paiements. La validation et le message de test peuvent consommer du crédit API.

[Voir les étapes](https://wikg1018.github.io/FreeSeekApp/fr/guides/deepseek-api-key/) · [Créer une clé DeepSeek](https://platform.deepseek.com/api_keys) · [Consulter ma consommation](https://platform.deepseek.com/usage) · [Prix de l’API DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

Pour utiliser une API compatible avec OpenAI, ouvrez **Réglages → Service API → Configuration avancée de l’API**, indiquez l’adresse du service, la clé et l’identifiant du modèle, puis choisissez **Tester le modèle**. Si seule la version web échoue, vérifiez que le fournisseur accepte les requêtes du navigateur depuis ce site.

## Reprendre une discussion après avoir atteint la limite de DeepSeek

Exportez votre historique depuis l’application officielle et poursuivez avec votre propre compte API. Le quota du compte d’origine reste inchangé.

1. **Télécharger le ZIP** Dans les réglages de DeepSeek, ouvrez la gestion des données et demandez l’export de l’historique. Conservez le ZIP sans le décompresser.
2. **Importer dans FreeSeek** Ouvrez « Réglages → Gestion des données → Importer l’historique » et sélectionnez le ZIP. Laissez l’application au premier plan si l’archive est volumineuse.
3. **Comparer les doublons** Deux discussions peuvent porter le même titre. En cas de doublon, comparez les dates puis choisissez la version locale ou celle de la sauvegarde avant de fusionner.
4. **Reprendre au dernier passage** Recherchez le nom d’un personnage et relisez la dernière réponse. Vérifiez la clé dans « Réglages → Service API ». Si une pièce jointe manque dans l’archive, joignez de nouveau l’original.

   > Quels indices restent à expliquer dans le dernier chapitre ? Propose deux pistes et attends mon choix avant d’écrire la suite.

L’importation et la lecture se font sur votre appareil. L’envoi d’un message transmet le contexte utile au fournisseur et consomme des unités de son API.

[Voir les étapes](https://wikg1018.github.io/FreeSeekApp/fr/guides/import-deepseek/) · [Prix de l’API DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

## Retrouver une réponse et alléger une longue discussion

Saisissez quelques mots dans la barre latérale, puis ouvrez le résultat pour retrouver le message. Pour chercher une image, activez **Rechercher** et décrivez ce que vous voulez voir. Vous pouvez aussi recadrer une photo avant l’envoi. Le moteur de recherche reçoit les mots ou l’image que vous avez choisis.

Dans le menu de la discussion sur la barre latérale, choisissez **Résumer et compresser le contexte**. Le réglage **Portée du résumé** permet de garder les échanges récents en entier ou de sélectionner un passage pour cette fois. Le résumé utilise une partie de votre quota. Le texte d’origine reste sur l’appareil. Si un passage ne peut pas être résumé, FreeSeek le conserve et passe au suivant.

Dans **Réglages → Mémoire et agents**, vous pouvez consulter vos préférences, désactiver l’organisation automatique ou effacer un souvenir. Le modèle peut recevoir les éléments pertinents pour votre demande.

Sur ordinateur, ouvrez **Réglages → Mémoire (expérimental)**. Les nouvelles connexions personnalisées n’ont pas accès à la mémoire par défaut. Dans **Détails de la mémoire**, vous pouvez autoriser chaque connexion séparément. Lancez les tâches de l’agent sur le téléphone. Sur ordinateur, vous pouvez consulter l’historique et les fichiers importés.

## Faire lire un roman de DeepSeek avec Xiaomi MiMo

Essayez un dialogue à deux voix. Vérifiez la langue, la prononciation et le choix des personnages avant d’écouter tout un chapitre.

1. **Choisir le mode de lecture** Dans « Réglages → Préférences de discussion → Mode de lecture », choisissez « Voix des personnages ». Vous pouvez garder DeepSeek pour écrire.
2. **Connecter MiMo** Dans « Service vocal », sélectionnez Xiaomi MiMo. Pour une clé créée avec le lien ci-dessous, choisissez l’API facturée à l’usage. Vous pouvez réutiliser une connexion enregistrée.
3. **Écouter la scène** Essayez les voix du narrateur et du personnage principal. Enregistrez, envoyez l’exemple puis appuyez sur « Lire » dans la réponse.

   > Dans un phare, Mina demande à Léo qui a écrit la lettre. Donne à chacun deux répliques, indique qui parle et ajoute une phrase de narration.
4. **Associer les surnoms** Dans la liste en haut de la conversation, ouvrez une fiche et ajoutez le surnom comme alias. Modifiez la description de la voix et écoutez le résultat.

Le prestataire vocal reçoit le texte et les consignes de lecture. Les langues varient selon le modèle. La rédaction et la lecture peuvent avoir des tarifs distincts.

[Voir les étapes](https://wikg1018.github.io/FreeSeekApp/fr/guides/mimo-tts/) · [Créer une clé Xiaomi](https://platform.xiaomimimo.com/#/console/api-keys) · [Tarifs de MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Synchroniser ses discussions entre Android et Windows

Ouvrez « Réglages → Gestion des données → Synchronisation » sur les deux appareils. Pour un transfert unique, vous pouvez aussi utiliser une archive ZIP.

1. **Sur le même réseau Wi-Fi** Activez « Réseau local » des deux côtés. Lancez « Démarrer la synchronisation » sur le premier et « Rejoindre » sur le second. Scannez ou collez le code et comparez les chiffres avant de confirmer.
2. **Sur des réseaux différents** Ouvrez « Mon espace en ligne » et saisissez l’adresse HTTPS WebDAV, le compte et le mot de passe d’application. Une page de gestion du NAS ou un lien de partage ne convient pas.
3. **Chiffrer la copie** Créez un mot de passe de synchronisation distinct d’au moins 10 caractères. Utilisez le même sur les deux appareils et conservez-le. Sans lui, la copie restera illisible.
4. **Vérifier le transfert** Pour le stockage en ligne, choisissez « Synchroniser » sur chaque appareil à tour de rôle. Vérifiez le dernier message et ses pièces jointes. Le mode automatique nécessite un premier succès. En réseau local, la confiance doit être réciproque.

La synchronisation est facultative. Les modifications concurrentes sont conservées en deux versions. Une suppression reste locale. Entrez les clés API séparément. Le stockage en ligne peut être payant.

[Voir les étapes](https://wikg1018.github.io/FreeSeekApp/fr/guides/sync-android-windows/)

## Avant de changer d’appareil

Ouvrez **Réglages → Gestion des données → Exporter toutes les discussions** et sauvegardez le ZIP dans un endroit sûr en dehors de l’appareil. Sur le nouvel appareil, ouvrez **Réglages → Gestion des données → Importer l’historique** et sélectionnez le ZIP sans le décompresser. Vérifiez que vous pouvez ouvrir la dernière réponse et les pièces jointes avant d’effacer les anciennes données. Saisissez à nouveau votre clé API.

Dans le navigateur, la synchronisation est manuelle et passe par un serveur WebDAV qui autorise les connexions depuis le site. Pour relier deux appareils sur le même réseau, utilisez les applications Android ou Windows. Seule la version Android peut agir dans d’autres applications.

## Préparer un café littéraire avec Agent sur Android

Demandez d’abord le plan de la rencontre. Vérifiez les horaires puis faites préparer une invitation, un programme et une fiche d’inscription.

1. **Activer Agent** Dans « Réglages → Mémoire et agents », activez « Proposer le mode Agent ». Ouvrez une nouvelle conversation en mode Agent et choisissez un modèle compatible avec les appels d’outils.
2. **Vérifier le plan** Sélectionnez « Plan » et envoyez l’exemple. Ajustez la durée et les champs demandés puis choisissez « Exécuter ce plan ».

   > Prépare un café littéraire samedi à 16 h à la librairie du quai. Crée une invitation HTML, un déroulé d’une heure et un CSV limité au pseudonyme et au titre du livre. Montre-moi le plan avant de commencer.
3. **Suivre le travail** Le plan se trouve au-dessus du champ de saisie. Ouvrez les étapes de la réponse pour en consulter le détail. Si une question apparaît, cochez votre choix et validez.
4. **Relire les fichiers** Vérifiez le lieu, l’heure, la durée totale et les colonnes du formulaire. Enregistrez les originaux avant de les partager.

Agent est désactivé par défaut. Une tâche peut solliciter le modèle plusieurs fois. Cet exemple ne nécessite aucun accès aux autres applications. Installez l’environnement uniquement si une tâche requiert Python ou Node.js.

[Voir les étapes](https://wikg1018.github.io/FreeSeekApp/fr/guides/mobile-agent/)

## Où sont mes discussions ?

Par défaut, vos messages et pièces jointes restent sur cet appareil. Lors d’un envoi, le fournisseur reçoit les éléments utiles à la réponse. Vous pouvez exporter un ZIP ou activer la synchronisation.

## Consommation et coût

Les montants affichés sont des estimations. La rédaction et la synthèse vocale peuvent être facturées séparément. Vérifiez le tarif du modèle vocal avant d’écouter tout un chapitre. [Voir les tarifs de MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Si une photo ne part pas sur iPhone

La mention 2/2 désigne la deuxième version de la réponse. Si un avertissement signale des discussions non enregistrées, touchez **Sauvegarder les discussions non enregistrées** et enregistrez le ZIP dans Fichiers avant de quitter la page. Conservez les données du site dans Safari et l’icône sur l’écran d’accueil. Si l’original est illisible, sélectionnez à nouveau la photo avec le bouton +. En cas de refus du fournisseur, vérifiez les droits et les limites de stockage.

Si le problème persiste, ouvrez **Réglages → À propos de FreeSeek → Enregistrer le diagnostic dans un fichier**. Précisez l’heure, la version et les étapes à suivre pour reproduire le problème. Vérifiez le fichier avant de le partager. Gardez vos clés, vos photos et vos conversations privées. [GitHub Issues](https://github.com/WikG1018/FreeSeekApp/issues)

FreeSeek est un logiciel indépendant basé sur chat-demo de DeepSeek, sans affiliation avec DeepSeek. [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) · [MIT](https://github.com/WikG1018/FreeSeekApp/blob/master/LICENSE)
